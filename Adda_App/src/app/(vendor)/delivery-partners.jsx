import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { AsyncView, Badge, Button, Card, DetailHeader, Field, Hint, LoadingList, Screen, SectionTitle, T } from '../../components/ui';
import { useToast } from '../../context/toast';
import { useAction, useApi } from '../../hooks/useApi';
import { api } from '../../lib/api';
import { confirm } from '../../lib/dialog';
import { formatDateTime, money } from '../../lib/format';
import { emailError, nameError, passwordError, phoneError, phoneInput } from '../../lib/validation';
import { payToLabel, toPaise } from '../../lib/withdrawal';
import { colors } from '../../theme';

const emptyPartner = () => ({ name: '', email: '', password: '', phone: '', fee: '' });

/** Validates the add / edit form → { errors, body }. Fee in rupees → paise. Editing never sends email or password. */
function partnerPayload(v, editing) {
  const errors = {};
  const n = nameError(v.name);
  if (n) errors.name = n;
  if (!editing) {
    const e = emailError(v.email);
    if (e) errors.email = e;
    const p = passwordError(v.password);
    if (p) errors.password = p;
  }
  if (String(v.phone || '').trim()) {
    const ph = phoneError(v.phone);
    if (ph) errors.phone = ph;
  }
  const feePaise = toPaise(v.fee);
  if (feePaise === null) errors.fee = 'Enter the fee per delivery in rupees, e.g. 40 or 35.50';
  else if (feePaise > 1_000_000) errors.fee = 'Keep the fee under ₹10,000';
  if (Object.keys(errors).length) return { errors, body: null };
  const digits = String(v.phone || '').replace(/\D/g, '').slice(-10);
  const body = editing
    ? { name: v.name.trim(), phone: digits || null, feePaise }
    : { name: v.name.trim(), email: v.email.trim().toLowerCase(), password: v.password, ...(digits ? { phone: digits } : {}), feePaise };
  return { errors, body };
}

/**
 * Vendor → Delivery partners (skills/delivery-partners): add the people who deliver your product orders, their fee
 * per delivery, sign-in and on/off; pay their withdrawal requests yourself and record the reference.
 */
export default function DeliveryPartners() {
  const partners = useApi('/vendor/delivery-partners');
  const payouts = useApi('/vendor/delivery-payouts', { query: { status: 'requested', limit: 50 } });
  const [form, setForm] = useState(null); // { mode: 'add' | 'edit' | 'password', partner?, values }
  const reload = () => (partners.reload(), payouts.reload());
  return (
    <Screen header={<DetailHeader title="Delivery partners" fallback="/vendor-profile" />} refreshing={partners.refreshing} onRefresh={() => (partners.refresh(), payouts.refresh())}>
      <Hint icon="bicycle-outline">Delivery partners sign in to the NIVASA app with the email and password you set (choose “Delivery”). Assign them to an order from the order screen; they complete it with a code the customer receives by email.</Hint>

      {payouts.data?.items?.length ? (
        <>
          <SectionTitle title={`Withdrawal requests (${payouts.data.items.length})`} />
          {payouts.data.items.map((p) => (
            <PayoutCard key={p._id} p={p} onDone={reload} />
          ))}
        </>
      ) : null}

      <SectionTitle title="Your partners" action={form ? null : 'Add partner'} onAction={() => setForm({ mode: 'add', values: emptyPartner() })} />
      {form ? <PartnerForm form={form} onClose={() => setForm(null)} onSaved={() => (setForm(null), reload())} /> : null}
      <AsyncView state={partners} skeleton={<LoadingList rows={2} card={110} />} empty={{ when: (d) => !d.items.length && !form, icon: 'bicycle-outline', title: 'No delivery partners yet', message: 'Add the people who deliver your orders. You set how much they get per delivery.' }}>
        {(d) => (
          <View style={{ gap: 10 }}>
            {d.items.map((u) => (
              <PartnerCard key={u._id} u={u} onEdit={() => setForm({ mode: 'edit', partner: u, values: { name: u.name || '', email: u.email || '', password: '', phone: u.phone || '', fee: String((u.feePaise || 0) / 100) } })} onPassword={() => setForm({ mode: 'password', partner: u, values: { password: '' } })} onChanged={reload} />
            ))}
          </View>
        )}
      </AsyncView>
      {partners.data && !partners.data.items.length && !form ? <Button title="Add a delivery partner" icon="person-add-outline" onPress={() => setForm({ mode: 'add', values: emptyPartner() })} /> : null}
    </Screen>
  );
}

function PartnerCard({ u, onEdit, onPassword, onChanged }) {
  const toast = useToast();
  const on = u.status === 'active';
  const [toggle, busy] = useAction(async () => {
    if (on && !(await confirm({ title: `Turn off ${u.name}?`, message: 'They are signed out and can’t sign in or be assigned until you turn them back on. Their wallet stays.', confirmText: 'Turn off', destructive: true }))) return;
    try {
      await api(`/vendor/delivery-partners/${u._id}`, { method: 'PATCH', body: { status: on ? 'disabled' : 'active' } });
      toast.success(on ? `${u.name} turned off` : `${u.name} turned on`);
      onChanged();
    } catch (err) {
      toast.error(err.message);
    }
  });
  return (
    <Card style={{ gap: 8 }}>
      <View style={styles.row}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T weight="extrabold" size={14} numberOfLines={1}>
            {u.name}
          </T>
          <T size={12} color={colors.muted} numberOfLines={1}>
            {u.email}
            {u.phone ? ` · +91 ${u.phone}` : ''}
          </T>
        </View>
        <Badge label={on ? 'Active' : 'Off'} tone={on ? 'success' : 'neutral'} />
      </View>
      <View style={styles.row}>
        <T size={12.5} color={colors.textSoft} style={{ flex: 1 }}>
          {money(u.feePaise)} per delivery · {u.activeOrders || 0} open
        </T>
        <T size={12.5} weight="bold" color={u.wallet?.balancePaise ? colors.amber : colors.muted}>
          Owed {money(u.wallet?.balancePaise || 0)}
        </T>
      </View>
      <T size={11} color={colors.muted}>
        {u.wallet?.deliveries || 0} deliveries · paid {money(u.wallet?.paidOutPaise || 0)} · last sign-in {u.lastLoginAt ? formatDateTime(u.lastLoginAt) : 'never'}
      </T>
      <View style={[styles.row, { flexWrap: 'wrap' }]}>
        <Button small title="Edit" icon="create-outline" variant="outline" onPress={onEdit} />
        <Button small title="Password" icon="key-outline" variant="outline" onPress={onPassword} />
        <Button small title={on ? 'Turn off' : 'Turn on'} icon={on ? 'pause-circle-outline' : 'play-circle-outline'} variant={on ? 'alt' : 'outline'} loading={busy} onPress={toggle} />
      </View>
    </Card>
  );
}

function PartnerForm({ form, onClose, onSaved }) {
  const toast = useToast();
  const [v, setV] = useState(form.values);
  const [errors, setErrors] = useState({});
  const set = (k) => (x) => (setV((s) => ({ ...s, [k]: k === 'phone' ? phoneInput(x) : x })), setErrors((e) => ({ ...e, [k]: null })));
  const editing = form.mode === 'edit';
  const [save, busy] = useAction(async () => {
    try {
      if (form.mode === 'password') {
        const p = passwordError(v.password);
        setErrors({ password: p });
        if (p) return;
        await api(`/vendor/delivery-partners/${form.partner._id}/password`, { method: 'POST', body: { password: v.password } });
        toast.success(`New password set for ${form.partner.name}. Tell them — they were signed out.`);
        return onSaved();
      }
      const { errors: errs, body } = partnerPayload(v, editing);
      setErrors(errs);
      if (!body) return;
      if (editing) await api(`/vendor/delivery-partners/${form.partner._id}`, { method: 'PATCH', body });
      else await api('/vendor/delivery-partners', { method: 'POST', body });
      toast.success(editing ? 'Partner updated' : `${body.name} added. Share the email and password with them.`);
      onSaved();
    } catch (err) {
      if (err.code === 'EMAIL_EXISTS') setErrors({ email: err.message });
      else if (err.code === 'ACCOUNT_EXISTS') setErrors({ phone: err.message });
      else if (err.details?.length) setErrors(Object.fromEntries(err.details.map((x) => [x.path === 'feePaise' ? 'fee' : String(x.path || '').split('.')[0], x.message])));
      else if (/password/i.test(err.message)) setErrors({ password: err.message });
      else toast.error(err.message);
    }
  });
  return (
    <Card style={{ gap: 12 }} testID="partner-form">
      <T weight="extrabold" size={14} color={colors.navy}>
        {form.mode === 'add' ? 'Add a delivery partner' : form.mode === 'edit' ? `Edit ${form.partner.name}` : `New password for ${form.partner.name}`}
      </T>
      {form.mode === 'password' ? (
        <Field label="New password" value={v.password} onChangeText={set('password')} secure autoCapitalize="none" placeholder="At least 10 characters, letters and numbers" error={errors.password} />
      ) : (
        <>
          <Field label="Full name" value={v.name} onChangeText={set('name')} autoCapitalize="words" maxLength={120} placeholder="e.g. Raju Kumar" error={errors.name} />
          {editing ? (
            <Field label="Email (sign-in)" value={v.email} editable={false} hint="The email can’t be changed here." />
          ) : (
            <>
              <Field label="Email (they sign in with it)" value={v.email} onChangeText={set('email')} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} maxLength={200} placeholder="name@example.com" error={errors.email} />
              <Field label="Password" value={v.password} onChangeText={set('password')} secure autoCapitalize="none" placeholder="At least 10 characters, letters and numbers" error={errors.password} />
            </>
          )}
          <Field label="Mobile (optional)" prefix="+91" value={v.phone} onChangeText={set('phone')} keyboardType="number-pad" maxLength={14} placeholder="98765 43210" error={errors.phone} hint="Customers can call them about the delivery." />
          <Field label="Fee per delivery (₹)" value={v.fee} onChangeText={set('fee')} keyboardType="decimal-pad" maxLength={8} placeholder="40" error={errors.fee} hint={editing ? 'A change applies to orders you assign from now on.' : 'Added to their wallet for every delivery they complete.'} />
        </>
      )}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button title="Cancel" variant="alt" disabled={busy} onPress={onClose} style={{ flex: 1 }} />
        <Button title={form.mode === 'add' ? 'Add partner' : 'Save'} loading={busy} onPress={save} style={{ flex: 1 }} testID="partner-save" />
      </View>
    </Card>
  );
}

function PayoutCard({ p, onDone }) {
  const toast = useToast();
  const [mode, setMode] = useState(null); // 'paid' | 'rejected'
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [decide, busy] = useAction(async () => {
    const value = text.trim();
    if (mode === 'paid' && value.length < 4) return setError('Enter the UTR / UPI reference of your payment (at least 4 characters)');
    if (mode === 'rejected' && value.length < 3) return setError('Tell them why (at least 3 characters)');
    try {
      await api(`/vendor/delivery-payouts/${p._id}/decision`, { method: 'POST', body: mode === 'paid' ? { decision: 'paid', reference: value } : { decision: 'rejected', note: value } });
      toast.success(mode === 'paid' ? 'Marked paid — taken off their balance' : 'Request rejected');
      onDone();
    } catch (err) {
      toast.error(err.message);
      if (err.status === 409) onDone();
    }
  });
  return (
    <Card style={{ gap: 8 }}>
      <View style={styles.row}>
        <T weight="extrabold" size={15} style={{ flex: 1 }}>
          {money(p.amountPaise)}
        </T>
        <Badge label="Waiting for you" tone="warning" />
      </View>
      <T size={12.5} color={colors.textSoft}>
        {p.partner?.name || 'Partner'} · requested {formatDateTime(p.createdAt)}
      </T>
      <T size={13} weight="semibold" color={colors.navy} selectable>
        Pay to: {payToLabel(p.payTo)}
      </T>
      {p.note ? (
        <T size={12} color={colors.muted}>
          “{p.note}”
        </T>
      ) : null}
      {mode ? (
        <>
          <Field label={mode === 'paid' ? 'Payment reference (UTR / UPI ref)' : 'Reason (they see it)'} value={text} onChangeText={(x) => (setText(x), setError(null))} maxLength={mode === 'paid' ? 100 : 300} autoCapitalize={mode === 'paid' ? 'characters' : 'sentences'} placeholder={mode === 'paid' ? 'e.g. 432198765432' : 'e.g. Wrong account number'} error={error} />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button title="Back" variant="alt" disabled={busy} onPress={() => (setMode(null), setText(''), setError(null))} style={{ flex: 1 }} />
            <Button title={mode === 'paid' ? 'Mark paid' : 'Reject'} variant={mode === 'paid' ? 'primary' : 'danger'} loading={busy} onPress={decide} style={{ flex: 1 }} />
          </View>
        </>
      ) : (
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button title="Reject" variant="alt" onPress={() => setMode('rejected')} style={{ flex: 1 }} />
          <Button title="I paid — mark paid" icon="checkmark" onPress={() => setMode('paid')} style={{ flex: 1 }} />
        </View>
      )}
      <T size={11} color={colors.muted}>
        Send the money from your bank or UPI app first; NIVASA doesn’t move it.
      </T>
    </Card>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});

