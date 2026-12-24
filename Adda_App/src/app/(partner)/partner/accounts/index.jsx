import { useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { Badge, Button, Chips, EmptyState, T, TextLink } from '../../../../components/ui';
import { CardHead, confirmThen, ListFilters, PagedList, PartnerScreen, PCard, usePagedList, usePartnerAction, useTextPrompt, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { api } from '../../../../lib/api';
import { formatDate, timeAgo } from '../../../../lib/format';
import { colors } from '../../../../theme';

const STATUS_TABS = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'pending_setup', label: 'Setup pending' },
  { value: 'disabled', label: 'Disabled' },
];
const ACCOUNT_TYPES = [
  { value: '', label: 'Members & vendors' },
  { value: 'member', label: 'Members' },
  { value: 'vendor', label: 'Vendors' },
];
const ROLES = [
  { value: '', label: 'All roles' },
  { value: 'user', label: 'Users' },
  { value: 'super_admin', label: 'Super admins' },
  { value: 'sub_admin', label: 'Partners' },
];
const roleLabel = (r) => (r === 'super_admin' ? 'Super admin' : r === 'sub_admin' ? 'Partner' : 'User');

/**
 * Every sign-in account (Master Admin → Accounts, permission accounts.view; GET /platform/users). Contact details are
 * masked. accounts.manage: enable / disable (POST /platform/users/:id/active|disabled). Tapping an account opens the
 * member profile (needs members.view), as the name link does in Master Admin.
 */
export default function PartnerAccounts() {
  const { user: me, canManage, canView } = useAuth();
  const manage = canManage('accounts');
  const [status, setStatus] = useState('');
  const [accountType, setAccountType] = useState('');
  const [role, setRole] = useState('');
  const [q, setQ] = useState('');
  const list = usePagedList('/platform/users', { status, role, accountType, q, sort: '-createdAt' });
  const [ask, sheet] = useTextPrompt();
  const [busyId, setBusyId] = useState(null);
  const [run] = usePartnerAction((u, to, reason) => api(`/platform/users/${u._id}/${to}`, { method: 'POST', body: reason ? { reason } : {} }).then(() => ({ u, to })), {
    success: ({ u, to }) => (to === 'disabled' ? `${u.name || 'User'} disabled and signed out everywhere` : `${u.name || 'User'} re-enabled`),
    onDone: () => list.reload(),
  });
  const act = async (u, to, reason) => {
    setBusyId(u._id);
    try {
      await run(u, to, reason);
    } finally {
      setBusyId(null);
    }
  };
  const reasonFor = (u) => (String(u._id) === String(me?._id) ? 'You can’t change your own account' : u.platformRole === 'super_admin' ? 'Super admin accounts are managed from the server console' : u.platformRole === 'sub_admin' ? 'Partners are managed by the platform owner' : u.status === 'pending_setup' ? 'This account hasn’t completed setup yet' : null);
  const askDisable = (u) => ask({ title: `Disable ${u.name || 'user'}`, message: 'They are signed out on every device and can’t sign in until re-enabled.', label: 'Reason', placeholder: 'Explain the reason (visible in the audit log)…', confirmText: 'Disable account', destructive: true }).then((v) => v && act(u, 'disabled', v));
  const askEnable = (u) => confirmThen({ title: `Enable ${u.name || 'user'}`, message: `${u.name || 'This user'} will be able to sign in again.`, confirmText: 'Enable' }, () => act(u, 'active'));
  const filtered = Boolean(q || status || role || accountType);

  return (
    <PartnerScreen area="accounts" title="Accounts" refreshing={list.refreshing} onRefresh={list.refresh}>
      <T size={12} color={colors.muted}>
        Every sign-in account on Nivasa — members (residents and customers) and vendors (list properties and services). Contact details are masked{canView('members') ? ' — open a profile to reveal them (logged).' : '.'}
      </T>
      <ListFilters search={q} onSearch={setQ} placeholder="Name, phone or email" filters={STATUS_TABS} value={status} onChange={setStatus} />
      <View style={{ gap: 8 }} testID="partner-accounts-filters">
        <Chips options={ACCOUNT_TYPES} value={accountType} onChange={setAccountType} />
        <Chips options={ROLES} value={role} onChange={setRole} />
      </View>
      <PagedList
        list={list}
        empty={<EmptyState icon="people-outline" title={filtered ? 'No users match' : 'No users yet'} />}
        renderItem={(u) => {
          const blocked = reasonFor(u);
          const openable = canView('members');
          return (
            <PCard onPress={openable ? () => router.push(`/partner/members/${u._id}`) : undefined} testID={`partner-account-${u._id}`}>
              <CardHead
                title={u.name || 'Unnamed'}
                right={<Badge status={u.status} />}
                chevron={openable}
                lines={[[u.email, u.phone].filter(Boolean).join(' · ') || '—', `${u.accountType === 'vendor' ? 'Vendor' : 'Member'} · ${roleLabel(u.platformRole)}${u.city ? ` · ${u.city}` : ''}`, `Joined ${formatDate(u.createdAt)} · last sign-in ${u.lastLoginAt ? timeAgo(u.lastLoginAt) : '—'}`, u.status === 'disabled' && u.disabledReason ? `Disabled: ${u.disabledReason}` : null]}
              />
              {u.accountType === 'vendor' && canView('vendors') ? <TextLink title="Open vendor & KYC" size={12.5} onPress={() => router.push(`/partner/vendors/${u._id}`)} /> : null}
              {manage ? (
                blocked ? (
                  <T size={11.5} color={colors.subtle}>
                    {blocked}
                  </T>
                ) : u.status === 'disabled' ? (
                  <Button small variant="brand" icon="play-outline" title="Enable" loading={busyId === u._id} onPress={() => askEnable(u)} style={{ minHeight: 44, alignSelf: 'flex-start' }} testID={`partner-account-enable-${u._id}`} />
                ) : (
                  <Button small variant="danger" icon="ban-outline" title="Disable" loading={busyId === u._id} onPress={() => askDisable(u)} style={{ minHeight: 44, alignSelf: 'flex-start' }} testID={`partner-account-disable-${u._id}`} />
                )
              ) : null}
            </PCard>
          );
        }}
      />
      <ViewOnlyNote area="accounts" what="enable or disable accounts" />
      {sheet}
    </PartnerScreen>
  );
}
