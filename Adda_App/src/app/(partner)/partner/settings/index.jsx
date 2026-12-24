import { useState } from 'react';
import { Switch, View } from 'react-native';
import { Badge, Button, Divider, ErrorState, Field, Hint, LoadingList, T } from '../../../../components/ui';
import { PartnerScreen, PCard, usePartnerAction, ViewOnlyNote } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useApi } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import { isValidEmail, isValidPhone, normalizePhone } from '../../../../lib/validation';
import { colors } from '../../../../theme';

const PROVIDER_NAMES = { cashfree: 'Cashfree', razorpay: 'Razorpay', manual: 'Manual' };
const providerName = (p) => (p ? PROVIDER_NAMES[p] || p.charAt(0).toUpperCase() + p.slice(1) : null);

/** Same labels, help and validation as Master Admin → Settings. */
const META = {
  'listings.requireApproval': { label: 'Independent listings need approval', description: 'Vendor property and service listings, and marketplace listings not linked to a society, wait for platform moderation before they are visible.' },
  'support.email': { label: 'Support email', description: 'Shown to users who need help.', validate: (v) => (!v || isValidEmail(v) ? null : 'Enter a valid email address'), placeholder: 'support@example.com', keyboardType: 'email-address' },
  'ads.dayOptions': {
    label: 'Boost (ad) durations',
    description: 'Day options vendors can choose when boosting a post — 1 to 6 numbers from 1 to 30, separated by commas.',
    validate: (v) => {
      const days = String(v || '').split(',').map((d) => d.trim());
      const ok = days.length >= 1 && days.length <= 6 && days.every((d) => /^\d{1,2}$/.test(d) && +d >= 1 && +d <= 30) && new Set(days.map(Number)).size === days.length;
      return ok ? null : 'Use 1–6 different numbers from 1 to 30, separated by commas, e.g. 3,7,15,30';
    },
    placeholder: '3,7,15,30',
    keyboardType: 'numbers-and-punctuation',
  },
  'support.phone': { label: 'Support phone', description: 'Shown to users who need help (10-digit Indian mobile).', validate: (v) => (!v || isValidPhone(v) ? null : 'Enter a valid 10-digit mobile number'), normalize: normalizePhone, placeholder: '98765 43210', keyboardType: 'phone-pad' },
};

/** Partner → Settings (Master Admin → Settings, permission settings.view; changes need settings.manage). */
export default function PartnerSettings() {
  const { canManage } = useAuth();
  const readOnly = !canManage('settings');
  const q = useApi('/platform/settings');
  const config = useApi('/public/config', { refetchOnFocus: false });
  const c = config.data;
  return (
    <PartnerScreen area="settings" title="Settings" refreshing={q.refreshing} onRefresh={() => (q.refresh(), config.refresh())}>
      <T size={12.5} color={colors.muted}>
        {readOnly ? 'Platform-wide configuration · view only' : 'Platform-wide configuration'}
      </T>
      {q.loading && !q.data ? <LoadingList rows={4} card={90} /> : null}
      {q.error && !q.data ? <ErrorState error={q.error} onRetry={q.reload} /> : null}
      {q.data ? (
        <PCard testID="partner-settings">
          <T weight="bold" size={14} color={colors.navy}>
            Platform settings
          </T>
          {q.data.items.map((it, i) => (
            <View key={it.key}>
              {i ? <Divider /> : null}
              <SettingRow key={`${it.key}:${JSON.stringify(it.value)}`} item={it} onSaved={q.reload} readOnly={readOnly} />
            </View>
          ))}
        </PCard>
      ) : null}
      {q.data ? <ViewOnlyNote area="settings" what="change settings" /> : null}
      <PCard>
        <T weight="bold" size={14} color={colors.navy}>
          Server capabilities
        </T>
        {c ? (
          [
            ['Environment', c.environment],
            ['SMS OTP sign-in', c.otp?.available ? (c.otp.testMode ? 'Test mode' : c.otp.provider || 'Available') : 'Unavailable'],
            ['Resident password sign-in', c.passwordLogin?.available ? 'On' : 'Off'],
            ['Online payments', c.payments?.gatewayConfigured ? `${providerName(c.payments.provider) || 'Configured'}${c.payments.mode === 'sandbox' ? ' · Test mode' : c.payments.mode === 'production' ? ' · Live' : ''}` : 'Not configured'],
            ['Uploads', `${c.uploads?.maxMb} MB · ${(c.uploads?.types || []).map((t) => t.split('/')[1]).join(', ')}`],
          ].map(([k, v]) => (
            <View key={k} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, minHeight: 32 }}>
              <T size={12.5} color={colors.muted} style={{ flexShrink: 1 }}>
                {k}
              </T>
              <Badge label={String(v ?? '—')} tone={/unavailable|not configured|off|test/i.test(String(v)) ? 'warning' : 'success'} style={{ flexShrink: 1, maxWidth: '60%' }} />
            </View>
          ))
        ) : (
          <T size={12} color={colors.muted}>
            {config.error ? config.error.message : 'Loading…'}
          </T>
        )}
        <Hint>These are read from the server’s environment and change only when the server is reconfigured.</Hint>
      </PCard>
    </PartnerScreen>
  );
}

/** One setting. `readOnly` (settings.view only): the value without Save. */
function SettingRow({ item, onSaved, readOnly }) {
  const meta = META[item.key] || { label: item.key };
  const [value, setValue] = useState(item.value);
  const [error, setError] = useState(null);
  const [save, busy] = usePartnerAction((v) => api(`/platform/settings/${encodeURIComponent(item.key)}`, { method: 'PUT', body: { value: v } }), { success: `${meta.label} saved`, onDone: onSaved });

  if (item.type === 'boolean') {
    const toggle = async (x) => {
      if (readOnly || busy) return;
      setValue(x);
      if (!(await save(x))) setValue(item.value);
    };
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, opacity: readOnly ? 0.85 : 1 }} testID={`partner-settings-${item.key}`}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <T weight="bold" size={13} color={colors.text}>
            {meta.label}
          </T>
          {meta.description ? (
            <T size={11.5} color={colors.muted}>
              {meta.description}
            </T>
          ) : null}
        </View>
        <Switch value={Boolean(value)} onValueChange={toggle} disabled={readOnly || busy} accessibilityLabel={meta.label} trackColor={{ true: '#e7cf7d', false: '#cbd5e1' }} thumbColor={value ? colors.navy : '#f8fafc'} />
      </View>
    );
  }

  const dirty = String(value ?? '') !== String(item.value ?? '');
  const submit = () => {
    if (readOnly) return;
    const problem = meta.validate?.(String(value ?? '').trim());
    if (problem) return setError(problem);
    save(meta.normalize ? meta.normalize(value) : String(value || '').trim());
  };
  return (
    <View style={{ gap: 8 }}>
      <Field
        label={meta.label}
        hint={meta.description}
        error={error}
        value={String(value ?? '')}
        onChangeText={(x) => (setValue(x), setError(null))}
        editable={!readOnly}
        placeholder={meta.placeholder}
        keyboardType={meta.keyboardType}
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={500}
        onSubmitEditing={submit}
        testID={`partner-settings-${item.key}`}
      />
      {!readOnly ? <Button title={dirty ? 'Save' : 'No changes to save'} small variant="brand" disabled={!dirty} loading={busy} onPress={submit} style={{ minHeight: 44 }} testID={`partner-settings-save-${item.key}`} /> : null}
    </View>
  );
}
