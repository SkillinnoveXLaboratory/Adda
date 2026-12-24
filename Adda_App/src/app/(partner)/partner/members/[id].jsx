import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Avatar, Badge, Button, Chips, ErrorState, Field, Hint, KeyValue, LoadingList, T } from '../../../../components/ui';
import { ActionRow, CardHead, PartnerScreen, PCard, usePartnerAction, useTextPrompt, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import { formatDate, formatDateTime, money, periodLabel, timeAgo, titleCase } from '../../../../lib/format';
import { isValidPhone, normalizePhone, phoneInput, PHONE_INPUT_MAX } from '../../../../lib/validation';
import { colors } from '../../../../theme';

const ROLE_LABELS = { admin: 'Admin', secretary: 'Secretary', treasurer: 'Treasurer', manager: 'Manager', committee: 'Committee member', gateman: 'Gate staff' };
const REASON_PLACEHOLDER = 'e.g. Resident called the helpline — verified by Aadhaar last 4 digits';

/** Membership decisions available per status (same as Master Admin). [action, label, destructive] */
const MEMBERSHIP_ACTIONS = {
  pending: [['approve', 'Approve', false], ['reject', 'Reject', true]],
  approved: [['suspend', 'Suspend', true], ['remove', 'Remove', true]],
  suspended: [['approve', 'Reinstate', false], ['remove', 'Remove', true]],
};

/** Same rule as the server: ≥ 10 characters, a letter and a number. */
function passwordProblems(pw) {
  const p = String(pw || '');
  const problems = [];
  if (p.length < 10) problems.push('At least 10 characters');
  if (!/[A-Za-z]/.test(p)) problems.push('At least one letter');
  if (!/\d/.test(p)) problems.push('At least one number');
  return problems;
}

/**
 * Member 360° profile (Master Admin → Members → member, permission members.view). Contact details are masked.
 * members.manage: reveal contact details (logged), set password, change mobile, sign out everywhere, move a membership
 * to another flat. accounts.manage: enable / disable the account. societies.manage: approve / reject / suspend /
 * reinstate / remove a membership. Platform owner, partner and your own account can't be changed here.
 */
export default function PartnerMember() {
  const { id } = useLocalSearchParams();
  const { user: me, canManage, canView } = useAuth();
  const canMembers = canManage('members');
  const canAccounts = canManage('accounts');
  const canSociety = canManage('societies');
  const q = useApi(`/platform/users/${id}/profile`);
  const p = q.data;
  const [ask, sheet] = useTextPrompt();
  const [modal, setModal] = useState(null);
  // Revealed details belong to one member: kept with their id so another profile never shows them.
  const [shown, setShown] = useState(null);
  const revealed = shown && shown.id === id ? shown.data : null;
  const setRevealed = (data) => setShown(data ? { id, data } : null);
  const [tab, setTab] = useState('activity');
  const done = () => {
    setModal(null);
    q.reload();
  };

  const [reveal, revealing] = usePartnerAction((reason) => api(`/platform/users/${id}/reveal`, { method: 'POST', body: { reason } }), { onDone: (r) => r && (setRevealed(r), q.reload()) });
  const [signOut, signingOut] = usePartnerAction((reason) => api(`/platform/users/${id}/sign-out-all`, { method: 'POST', body: { reason } }), { success: (r) => `Signed out of ${r.sessionsEnded} session${r.sessionsEnded === 1 ? '' : 's'}`, onDone: done });
  const [setStatus, settingStatus] = usePartnerAction((to, reason) => api(`/platform/users/${id}/${to}`, { method: 'POST', body: reason ? { reason } : {} }), { success: 'Account updated', onDone: done });
  const [decide] = usePartnerAction((m, action, reason) => api(`/platform/societies/${m.society._id}/manage/memberships/${m._id}/${action}`, { method: 'POST', body: { reason }, reason }), { success: 'Membership updated', onDone: done });
  const [deciding, setDeciding] = useState(null);

  const u = p?.user;
  const isOwner = u?.platformRole === 'super_admin';
  const isSub = u?.platformRole === 'sub_admin';
  const self = u && String(u._id) === String(me?._id);
  const locked = self || isOwner || isSub;
  const paidPaise = p ? p.payments.filter((x) => x.status === 'captured').reduce((a, x) => a + (x.amountPaise || 0), 0) : 0;
  const duePaise = p ? p.invoices.filter((i) => ['unpaid', 'partially_paid'].includes(i.status)).reduce((a, i) => a + ((i.totalPaise || 0) - (i.paidPaise || 0)), 0) : 0;

  const askReveal = () => ask({ title: 'Reveal contact details', message: 'Personal data is masked by default. Your reason is saved in the audit log (who viewed whose data, when and why).', label: 'Reason', placeholder: 'Explain the reason (visible in the audit log)…', confirmText: 'Reveal' }).then((v) => v && reveal(v));
  const askSignOut = () => ask({ title: 'Sign out on every device', message: 'The member must sign in again on the app and any panel.', label: 'Reason', placeholder: 'Explain the reason (visible in the audit log)…', confirmText: 'Sign out everywhere', destructive: true }).then((v) => v && signOut(v));
  const askDisable = () => ask({ title: `Disable ${u.name || 'account'}`, message: 'They are signed out everywhere and can’t sign in until re-enabled.', label: 'Reason', placeholder: 'Explain the reason (visible in the audit log)…', confirmText: 'Disable account', destructive: true }).then((v) => v && setStatus('disabled', v));
  const askDecide = (m, action, label, destructive) =>
    ask({ title: `${label} membership`, message: `${m.society?.name || ''} · ${[m.building?.name, m.flat?.number].filter(Boolean).join(' ')}. The member is notified.`, label: 'Reason', placeholder: 'Explain the reason (visible in the audit log)…', confirmText: label, destructive }).then(async (v) => {
      if (!v) return;
      setDeciding(`${m._id}-${action}`);
      try {
        await decide(m, action, v);
      } finally {
        setDeciding(null);
      }
    });

  const tabs = p
    ? [
        { value: 'activity', label: `Audit trail (${p.audit.length})` },
        { value: 'complaints', label: `Complaints (${p.complaints.length})` },
        { value: 'money', label: 'Invoices & payments' },
        { value: 'bookings', label: `Bookings (${p.bookings.length})` },
        { value: 'sessions', label: `Sessions (${p.sessions.length})` },
        { value: 'notifications', label: `Notifications (${p.notifications.length})` },
      ]
    : [];

  return (
    <PartnerScreen area="members" title={u?.name || 'Member'} fallback="/partner/members" refreshing={q.refreshing} onRefresh={q.refresh}>
      {q.loading && !p ? <LoadingList rows={4} card={110} /> : null}
      {q.error && !p ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {p ? (
        <View style={{ gap: 12 }} testID="partner-member">
          <PCard>
            <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
              <Avatar name={u.name} size={52} />
              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                <T weight="extrabold" size={15} color={colors.navy} numberOfLines={2}>
                  {u.name || 'Unnamed member'}
                </T>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  <Badge status={u.status} />
                  {isOwner ? <Badge tone="info" label="Platform owner" /> : null}
                  {isSub ? <Badge tone="info" label="Partner" /> : null}
                  {p.staff.length > 0 ? <Badge tone="info" label="Society staff" /> : null}
                  {u.phone && !u.phoneVerifiedAt ? <Badge tone="warning" label="Mobile not OTP-verified" /> : null}
                </View>
              </View>
            </View>
            <T size={12} color={colors.muted}>{`Account created ${formatDate(u.createdAt)} · last sign-in ${u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'never'}`}</T>
          </PCard>

          {locked ? <Hint icon="information-circle-outline">{self ? 'This is your own account. Manage it from My security.' : isSub ? 'Partner accounts are managed by the platform owner.' : 'Platform owner accounts are managed from the server console.'}</Hint> : null}
          {u.status === 'disabled' ? <Hint tone="coral" icon="ban-outline">{`Account disabled: ${u.disabledReason || 'No reason recorded.'}`}</Hint> : null}

          {!locked && (canMembers || canAccounts) ? (
            <View style={{ gap: 6 }}>
              <ActionRow>
                {canMembers ? <Button key="pw" small style={{ minHeight: 44 }} variant="outline" icon="key-outline" title="Set password" onPress={() => setModal({ type: 'password' })} testID="partner-member-password" /> : null}
                {canMembers ? <Button key="ph" small style={{ minHeight: 44 }} variant="outline" icon="phone-portrait-outline" title="Change mobile" onPress={() => setModal({ type: 'phone' })} testID="partner-member-phone" /> : null}
                {canMembers ? <Button key="so" small style={{ minHeight: 44 }} variant="outline" icon="log-out-outline" title="Sign out everywhere" disabled={!p.sessions.length} loading={signingOut} onPress={askSignOut} testID="partner-member-signout" /> : null}
                {!canAccounts ? null : u.status === 'disabled' ? (
                  <Button key="en" small style={{ minHeight: 44 }} variant="brand" icon="play-outline" title="Enable account" loading={settingStatus} onPress={() => setStatus('active')} testID="partner-member-enable" />
                ) : (
                  <Button key="dis" small style={{ minHeight: 44 }} variant="danger" icon="ban-outline" title="Disable" disabled={u.status === 'pending_setup'} loading={settingStatus} onPress={askDisable} testID="partner-member-disable" />
                )}
              </ActionRow>
              {canMembers && !p.sessions.length ? (
                <T size={11.5} color={colors.subtle}>
                  Sign out everywhere: no active sessions.
                </T>
              ) : null}
              {canAccounts && u.status === 'pending_setup' ? (
                <T size={11.5} color={colors.subtle}>
                  Disable: account setup not finished.
                </T>
              ) : null}
            </View>
          ) : null}

          <PCard testID="partner-member-contact">
            <T weight="bold" size={14} color={colors.navy}>
              Contact & account
            </T>
            {revealed ? (
              <View style={styles.revealed} testID="partner-member-revealed">
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name="eye-outline" size={15} color={colors.amber} />
                  <T weight="bold" size={11.5} color={colors.amber}>
                    Revealed — this view was logged
                  </T>
                </View>
                <KeyValue label="Mobile" value={revealed.phone || '—'} />
                <KeyValue label="Email" value={revealed.email || '—'} />
                <Button small variant="alt" icon="eye-off-outline" title="Hide again" onPress={() => setRevealed(null)} style={{ minHeight: 44, alignSelf: 'flex-start' }} />
              </View>
            ) : (
              <>
                <KeyValue label="Mobile" value={u.phone || '—'} />
                <KeyValue label="Email" value={u.email || '—'} />
                {canMembers && (u.phone || u.email) ? <Button small variant="outline" icon="eye-outline" title="Reveal contact details" loading={revealing} onPress={askReveal} style={{ minHeight: 44, alignSelf: 'flex-start' }} testID="partner-member-reveal" /> : null}
              </>
            )}
            <View style={styles.sep} />
            <KeyValue label="City" value={u.city || '—'} />
            <KeyValue label="Password changed" value={u.passwordChangedAt ? timeAgo(u.passwordChangedAt) : '—'} />
            <KeyValue label="Active sessions" value={String(p.sessions.length)} />
            <KeyValue label="Posts / listings / services" value={`${p.counts.posts} / ${p.counts.propertyListings + p.counts.marketListings} / ${p.counts.serviceOffers ?? 0}`} />
          </PCard>

          <View style={styles.metrics}>
            <Metric icon="home-outline" label="Memberships" value={String(p.memberships.length)} footer={`${p.memberships.filter((m) => m.status === 'approved').length} approved`} />
            <Metric icon="construct-outline" label="Complaints" value={String(p.complaints.length)} footer={`${p.complaints.filter((c) => ['pending', 'assigned', 'in_progress'].includes(c.status)).length} open`} />
            <Metric icon="cash-outline" label="Paid (recent)" value={money(paidPaise)} footer={`${p.payments.length} payments`} />
            <Metric icon="hourglass-outline" label="Dues on their flats" value={money(duePaise)} footer={`${p.invoices.length} invoices`} />
          </View>

          <PCard testID="partner-member-memberships">
            <T weight="bold" size={14} color={colors.navy}>
              Memberships & flats
            </T>
            {p.memberships.length ? (
              p.memberships.map((m) => {
                const decisions = canSociety ? MEMBERSHIP_ACTIONS[m.status] || [] : [];
                const movable = canMembers && ['pending', 'approved', 'suspended'].includes(m.status);
                return (
                  <View key={m._id} style={styles.row} testID={`partner-membership-${m._id}`}>
                    <CardHead
                      title={m.society?.name || 'Society'}
                      right={<Badge status={m.status === 'cancelled' ? 'removed' : m.status} />}
                      lines={[`${m.society?.code || ''} · ${[m.building?.name, m.flat?.number].filter(Boolean).join(' · ') || '—'} · ${titleCase(m.residentType || '')}`, `Requested ${formatDate(m.createdAt)}${m.decidedAt ? ` · decided ${formatDate(m.decidedAt)}${m.decidedBy?.name ? ` by ${m.decidedBy.name}` : ''}` : ''}`, m.decisionReason ? `Reason: ${m.decisionReason}` : null]}
                    />
                    <ActionRow>
                      {decisions.map(([action, label, destructive]) => (
                        <Button key={action} small style={{ minHeight: 44 }} variant={destructive ? 'danger' : 'brand'} title={label} loading={deciding === `${m._id}-${action}`} onPress={() => askDecide(m, action, label, destructive)} testID={`partner-membership-${action}`} />
                      ))}
                      {movable ? <Button key="mv" small style={{ minHeight: 44 }} variant="outline" icon="swap-horizontal-outline" title="Move" onPress={() => setModal({ type: 'move', m })} testID="partner-membership-move" /> : null}
                    </ActionRow>
                  </View>
                );
              })
            ) : (
              <T size={12.5} color={colors.muted}>
                No society memberships.
              </T>
            )}
          </PCard>

          {p.staff.length > 0 ? (
            <PCard>
              <T weight="bold" size={14} color={colors.navy}>
                Society staff roles
              </T>
              {p.staff.map((st) => {
                const openable = canView('societies') && st.society?._id;
                return (
                  <Pressable key={st._id} disabled={!openable} onPress={() => router.push(`/partner/societies/${st.society._id}`)} accessibilityRole={openable ? 'button' : 'text'} style={({ pressed }) => [styles.row, { minHeight: 44 }, pressed && { opacity: 0.7 }]}>
                    <CardHead title={st.society?.name || 'Society'} chevron={Boolean(openable)} right={<Badge status={st.status} />} lines={[ROLE_LABELS[st.role] || titleCase(st.role || '')]} />
                  </Pressable>
                );
              })}
            </PCard>
          ) : null}

          <Chips options={tabs} value={tab} onChange={setTab} />
          <PCard testID={`partner-member-tab-${tab}`}>
            <TabBody tab={tab} p={p} u={u} />
          </PCard>

          <ViewOnlyNote area="members" what="reveal contact details, set passwords or move memberships" />
        </View>
      ) : null}
      {modal?.type === 'password' && u ? <SetPasswordSheet user={u} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.type === 'phone' && u ? <ChangePhoneSheet user={u} onClose={() => setModal(null)} onDone={done} /> : null}
      {modal?.type === 'move' ? <MoveMembershipSheet membership={modal.m} onClose={() => setModal(null)} onDone={done} /> : null}
      {sheet}
    </PartnerScreen>
  );
}

function Metric({ icon, label, value, footer }) {
  return (
    <View style={styles.metric}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Ionicons name={icon} size={15} color={colors.goldDark} />
        <T size={11.5} color={colors.muted} numberOfLines={1} style={{ flex: 1 }}>
          {label}
        </T>
      </View>
      <T weight="extrabold" size={16} color={colors.navy} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
        {value}
      </T>
      <T size={11} color={colors.subtle} numberOfLines={2}>
        {footer}
      </T>
    </View>
  );
}

/** One list inside a tab: rows or a muted empty line. */
function Rows({ items, empty, render }) {
  if (!items?.length) {
    return (
      <T size={12.5} color={colors.muted}>
        {empty}
      </T>
    );
  }
  return items.map((x, i) => (
    <View key={x._id || i} style={i ? styles.row : null}>
      {render(x)}
    </View>
  ));
}

function TabBody({ tab, p, u }) {
  if (tab === 'complaints') {
    return <Rows items={p.complaints} empty="No complaints" render={(c) => <CardHead title={c.title} right={<Badge status={c.status} />} lines={[`${c.ticketNumber} · ${c.society?.name || ''}`, `Raised ${formatDate(c.createdAt)}`]} />} />;
  }
  if (tab === 'money') {
    return (
      <View style={{ gap: 8 }}>
        <T weight="bold" size={13} color={colors.navy}>
          Invoices
        </T>
        <Rows items={p.invoices} empty="No invoices for their flats" render={(i) => <CardHead title={i.invoiceNumber} right={<Badge status={i.status} />} lines={[`${periodLabel(i.period)} · ${i.flat?.number || ''}`, `Total ${money(i.totalPaise)}`]} />} />
        <View style={styles.sep} />
        <T weight="bold" size={13} color={colors.navy}>
          Payments
        </T>
        <Rows items={p.payments} empty="No payments" render={(x) => <CardHead title={money(x.amountPaise)} right={<Badge status={x.status} />} lines={[`Paid on ${formatDate(x.createdAt)} · ${titleCase(x.channel || x.method || '')}`, x.society?.name]} />} />
      </View>
    );
  }
  if (tab === 'bookings') {
    return <Rows items={p.bookings} empty="No bookings" render={(b) => <CardHead title={b.facility?.name || '—'} right={<Badge status={b.status} />} lines={[formatDateTime(b.start)]} />} />;
  }
  if (tab === 'sessions') {
    return <Rows items={p.sessions} empty="Not signed in anywhere" render={(s) => <CardHead title={s.deviceName || s.userAgent || '—'} right={<Badge tone={s.client === 'panel' ? 'info' : 'neutral'} label={s.client === 'panel' ? 'Admin panel' : 'Mobile app'} />} lines={[`IP ${s.ip || '—'}`, `Last used ${timeAgo(s.lastUsedAt || s.createdAt)} · expires ${formatDate(s.expiresAt)}`]} />} />;
  }
  if (tab === 'notifications') {
    return <Rows items={p.notifications} empty="No notifications" render={(n) => <CardHead title={n.title} lines={[`${titleCase(n.type || '')} · sent ${formatDateTime(n.createdAt)}`, n.readAt ? `Read ${timeAgo(n.readAt)}` : 'Unread']} />} />;
  }
  return <Rows items={p.audit} empty="No audit entries" render={(a) => <CardHead title={a.action} lines={[`${formatDateTime(a.createdAt)} · by ${String(a.actor?._id || a.actor) === String(u._id) ? 'This member' : a.actor?.name || '—'}`, a.summary || null]} />} />;
}

/** Bottom sheet with a scrollable body and a button row. */
function Sheet({ title, message, onClose, children, footer, testID }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
        <View style={[styles.sheet, { paddingBottom: 16 + insets.bottom }]} accessibilityViewIsModal testID={testID}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12 }} style={{ flexGrow: 0 }}>
            <T weight="extrabold" size={16} color={colors.navy}>
              {title}
            </T>
            {message ? (
              <T size={12.5} color={colors.muted} style={{ lineHeight: 18 }}>
                {message}
              </T>
            ) : null}
            {children}
          </ScrollView>
          <View style={{ flexDirection: 'row', gap: 10 }}>{footer}</View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const ReasonField = ({ value, onChange, error }) => <Field label="Reason (saved in the audit log)" value={value} onChangeText={onChange} error={error} multiline maxLength={500} placeholder={REASON_PLACEHOLDER} />;

function SheetButtons({ busy, onClose, onSubmit, title, testID }) {
  return [<Button key="c" title="Cancel" variant="alt" onPress={onClose} disabled={busy} style={{ flex: 1 }} />, <Button key="s" title={title} variant="brand" onPress={onSubmit} loading={busy} style={{ flex: 1.3 }} testID={testID} />];
}

/** POST /platform/users/:id/password (members.manage). */
function SetPasswordSheet({ user, onClose, onDone }) {
  const [v, setV] = useState({ password: '', confirm: '', reason: '' });
  const [errors, setErrors] = useState({});
  const [save, busy] = usePartnerAction(() => api(`/platform/users/${user._id}/password`, { method: 'POST', body: { password: v.password, reason: v.reason.trim() } }), { success: 'Password set. The member was signed out on every device.', onDone: (r) => r && onDone() });
  const set = (k) => (x) => (setV((s) => ({ ...s, [k]: x })), setErrors({}));
  const submit = () => {
    const errs = {};
    const problems = passwordProblems(v.password);
    if (problems.length) errs.password = `Password needs: ${problems.join(', ').toLowerCase()}`;
    if (!v.confirm) errs.confirm = 'Re-enter the password';
    else if (v.confirm !== v.password) errs.confirm = 'Passwords do not match';
    if (v.reason.trim().length < 3) errs.reason = 'A reason is required';
    setErrors(errs);
    if (!Object.keys(errs).length) save();
  };
  const rules = [
    ['At least 10 characters', v.password.length >= 10],
    ['Contains a letter', /[A-Za-z]/.test(v.password)],
    ['Contains a number', /\d/.test(v.password)],
  ];
  return (
    <Sheet title={`Set a new password for ${user.name || 'this member'}`} message="Share it with the member privately; ask them to change it from the app after signing in." onClose={busy ? () => {} : onClose} testID="partner-member-password-sheet" footer={SheetButtons({ busy, onClose, onSubmit: submit, title: 'Set password', testID: 'partner-member-password-submit' })}>
      <Field label="New password" value={v.password} onChangeText={set('password')} error={errors.password} secure autoCapitalize="none" autoCorrect={false} autoComplete="new-password" maxLength={200} testID="partner-member-password-input" />
      <View style={{ gap: 4 }}>
        {rules.map(([label, ok]) => (
          <View key={label} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Ionicons name={ok ? 'checkmark-circle' : 'ellipse-outline'} size={14} color={ok ? colors.green : colors.subtle} />
            <T size={11.5} color={ok ? colors.green : colors.muted}>
              {label}
            </T>
          </View>
        ))}
      </View>
      <Field label="Confirm password" value={v.confirm} onChangeText={set('confirm')} error={errors.confirm} secure autoCapitalize="none" autoCorrect={false} maxLength={200} testID="partner-member-password-confirm" />
      <ReasonField value={v.reason} onChange={set('reason')} error={errors.reason} />
    </Sheet>
  );
}

/** POST /platform/users/:id/phone (members.manage). */
function ChangePhoneSheet({ user, onClose, onDone }) {
  const [v, setV] = useState({ phone: '', reason: '' });
  const [errors, setErrors] = useState({});
  const [save, busy] = usePartnerAction(() => api(`/platform/users/${user._id}/phone`, { method: 'POST', body: { phone: normalizePhone(v.phone), reason: v.reason.trim() } }), { success: 'Mobile number updated. The member must sign in again with the new number.', onDone: (r) => r && onDone() });
  const set = (k) => (x) => (setV((s) => ({ ...s, [k]: x })), setErrors({}));
  const submit = () => {
    const errs = {};
    if (!isValidPhone(v.phone)) errs.phone = 'Enter a valid 10-digit Indian mobile number';
    if (v.reason.trim().length < 3) errs.reason = 'A reason is required';
    setErrors(errs);
    if (!Object.keys(errs).length) save();
  };
  return (
    <Sheet title="Correct the mobile number" message="The member is signed out everywhere and signs in with the new number." onClose={busy ? () => {} : onClose} testID="partner-member-phone-sheet" footer={SheetButtons({ busy, onClose, onSubmit: submit, title: 'Update number', testID: 'partner-member-phone-submit' })}>
      <Field label="New mobile number" prefix="+91" value={v.phone} onChangeText={(x) => set('phone')(phoneInput(x))} error={errors.phone} keyboardType="phone-pad" maxLength={PHONE_INPUT_MAX} testID="partner-member-phone-input" />
      <ReasonField value={v.reason} onChange={set('reason')} error={errors.reason} />
    </Sheet>
  );
}

/** POST /platform/memberships/:id/move (members.manage). Flats come from the society's flat list (needs societies.view). */
function MoveMembershipSheet({ membership, onClose, onDone }) {
  const { canView } = useAuth();
  const sid = membership?.society?._id;
  const canList = canView('societies') && Boolean(sid);
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setTerm(search.trim()), 400);
    return () => clearTimeout(t);
  }, [search]);
  const flats = useApi(canList ? `/platform/societies/${sid}/manage/flats` : null, { query: { q: term, limit: 50 }, enabled: canList, refetchOnFocus: false });
  const [v, setV] = useState({ flatId: '', residentType: membership?.residentType || 'owner', reason: '' });
  const [errors, setErrors] = useState({});
  const [save, busy] = usePartnerAction(() => api(`/platform/memberships/${membership._id}/move`, { method: 'POST', body: { flatId: v.flatId, residentType: v.residentType, reason: v.reason.trim() } }), { success: 'Membership moved', onDone: (r) => r && onDone() });
  const set = (k) => (x) => (setV((s) => ({ ...s, [k]: x })), setErrors({}));
  const submit = () => {
    const errs = {};
    if (!v.flatId) errs.flatId = 'Choose the flat';
    if (v.reason.trim().length < 3) errs.reason = 'A reason is required';
    setErrors(errs);
    if (!Object.keys(errs).length) save();
  };
  const options = (flats.data?.items || []).filter((f) => f._id !== membership?.flat?._id && f.active !== false);
  return (
    <Sheet title="Move to another flat" message={`${membership?.society?.name || ''} · now ${[membership?.building?.name, membership?.flat?.number].filter(Boolean).join(' ')}`} onClose={busy ? () => {} : onClose} testID="partner-member-move-sheet" footer={SheetButtons({ busy, onClose, onSubmit: submit, title: 'Move', testID: 'partner-member-move-submit' })}>
      {!canList ? (
        <Hint tone="amber" icon="lock-closed-outline">
          Choosing a flat needs “Societies · view” as well. Ask the platform owner, or move this membership from Master Admin.
        </Hint>
      ) : (
        <>
          <Field label="Find flat (number)" value={search} onChangeText={setSearch} placeholder="e.g. A-101" autoCapitalize="characters" autoCorrect={false} />
          <T weight="bold" size={12.5} color="#1e293b">
            Flat
          </T>
          {flats.loading && !flats.data ? <LoadingList rows={3} card={44} /> : null}
          {flats.error && !flats.data ? <ErrorState error={flats.error} onRetry={flats.reload} /> : null}
          {flats.data && !options.length ? (
            <T size={12.5} color={colors.muted}>
              No other active flats match.
            </T>
          ) : null}
          <View style={{ gap: 6 }} accessibilityRole="radiogroup">
            {options.map((f) => {
              const on = v.flatId === f._id;
              return (
                <Pressable key={f._id} onPress={() => set('flatId')(f._id)} accessibilityRole="radio" accessibilityState={{ checked: on }} style={({ pressed }) => [styles.radio, on && styles.radioOn, pressed && { opacity: 0.85 }]}>
                  <Ionicons name={on ? 'radio-button-on' : 'radio-button-off'} size={18} color={on ? colors.navy : colors.subtle} />
                  <T size={13} weight={on ? 'bold' : 'semibold'} style={{ flex: 1 }} numberOfLines={2}>
                    {`${[f.building?.name, f.number].filter(Boolean).join(' · ')} ${f.residents?.length ? `(${f.residents.length} resident${f.residents.length > 1 ? 's' : ''})` : '(vacant)'}`}
                  </T>
                </Pressable>
              );
            })}
          </View>
          {errors.flatId ? (
            <T size={12} color={colors.danger}>
              {errors.flatId}
            </T>
          ) : null}
        </>
      )}
      <T weight="bold" size={12.5} color="#1e293b">
        Resident type
      </T>
      <Chips
        options={[
          { value: 'owner', label: 'Owner' },
          { value: 'tenant', label: 'Tenant' },
          { value: 'family', label: 'Family' },
        ]}
        value={v.residentType}
        onChange={set('residentType')}
      />
      <ReasonField value={v.reason} onChange={set('reason')} error={errors.reason} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  revealed: { gap: 6, borderWidth: 1, borderColor: '#fde68a', backgroundColor: '#fffbeb', borderRadius: 12, padding: 10 },
  sep: { borderTopWidth: 1, borderTopColor: colors.divider, marginVertical: 2 },
  metrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  metric: { flexBasis: '46%', flexGrow: 1, minWidth: 0, backgroundColor: colors.white, borderRadius: 16, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 4 },
  row: { borderTopWidth: 1, borderTopColor: colors.divider, paddingTop: 10, gap: 8 },
  radio: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.inputBorder, backgroundColor: colors.white },
  radioOn: { borderColor: colors.navy, backgroundColor: colors.goldLight },
  backdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'flex-end' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 18, gap: 12, maxHeight: '92%' },
});
