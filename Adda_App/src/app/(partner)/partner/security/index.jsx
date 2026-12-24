import { useState } from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Button, Field, Hint, T } from '../../../../components/ui';
import { KVBlock, PartnerScreen, PCard } from '../../../../components/PartnerKit';
import { useAuth } from '../../../../context/auth';
import { useToast } from '../../../../context/toast';
import { useAction } from '../../../../hooks/useApi';
import { api } from '../../../../lib/api';
import { timeAgo } from '../../../../lib/format';
import { passwordStrength } from '../../../../lib/validation';
import { colors } from '../../../../theme';

const LEVELS = [
  ['Too weak', colors.danger],
  ['Weak', colors.amber],
  ['Good', '#f59e0b'],
  ['Strong', '#10b981'],
  ['Very strong', '#059669'],
];

/** Same rules and wording as Master Admin (PasswordFields → validatePasswords). */
function passwordProblems(pw) {
  const p = String(pw || '');
  const problems = [];
  if (p.length < 10) problems.push('At least 10 characters');
  if (!/[A-Za-z]/.test(p)) problems.push('At least one letter');
  if (!/\d/.test(p)) problems.push('At least one number');
  return problems;
}

/**
 * Partner → My security (Master Admin → My security; any partner, no area permission). Account details and
 * change password (POST /me/password — other sessions are signed out, this phone stays signed in).
 */
export default function PartnerSecurity() {
  const { user } = useAuth();
  const toast = useToast();
  const [v, setV] = useState({ current: '', password: '', confirm: '' });
  const [errors, setErrors] = useState({});
  const set = (k) => (x) => (setV((s) => ({ ...s, [k]: x })), setErrors({}));
  const strength = passwordStrength(v.password);
  const rules = [
    ['At least 10 characters', v.password.length >= 10],
    ['Contains a letter', /[A-Za-z]/.test(v.password)],
    ['Contains a number', /\d/.test(v.password)],
  ];

  const [save, busy] = useAction(async () => {
    const errs = {};
    const problems = passwordProblems(v.password);
    if (problems.length) errs.password = `Password needs: ${problems.join(', ').toLowerCase()}`;
    if (!v.confirm) errs.confirm = 'Re-enter the password';
    else if (v.confirm !== v.password) errs.confirm = 'Passwords do not match';
    if (!v.current) errs.current = 'Enter your current password';
    else if (v.current === v.password) errs.password = 'Choose a password different from your current one';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    try {
      await api('/me/password', { method: 'POST', body: { currentPassword: v.current, newPassword: v.password } });
      toast.success('Password changed. Your other sessions were signed out.');
      setV({ current: '', password: '', confirm: '' });
    } catch (err) {
      if (err?.code === 'PASSWORD_INCORRECT') setErrors({ current: err.message });
      else toast.error(err?.message || 'Could not change the password.');
    }
  });

  return (
    <PartnerScreen title="My security">
      <View style={{ gap: 14 }} testID="partner-security">
        <KVBlock
          title="Account"
          rows={[
            ['Name', user?.name || '—'],
            ['Email', user?.email || '—'],
            ['Last sign-in', user?.lastLoginAt ? timeAgo(user.lastLoginAt) : undefined],
          ]}
        />
        <PCard>
          <T weight="bold" size={14} color={colors.navy}>
            Change password
          </T>
          <Field label="Current password" value={v.current} onChangeText={set('current')} secure autoCapitalize="none" autoComplete="current-password" textContentType="password" error={errors.current} testID="partner-security-current" />
          <Field label="New password" value={v.password} onChangeText={set('password')} secure autoCapitalize="none" autoComplete="new-password" textContentType="newPassword" error={errors.password} testID="partner-security-new" />
          {v.password ? (
            <View style={{ gap: 4 }} accessibilityLiveRegion="polite">
              <View style={{ flexDirection: 'row', gap: 4 }}>
                {[0, 1, 2, 3].map((i) => (
                  <View key={i} style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: i < Math.max(strength, 1) ? LEVELS[strength][1] : colors.divider }} />
                ))}
              </View>
              <T weight="bold" size={11.5} color={LEVELS[strength][1]}>
                {LEVELS[strength][0]}
              </T>
            </View>
          ) : null}
          <View style={{ gap: 4 }}>
            {rules.map(([label, ok]) => (
              <View key={label} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons name={ok ? 'checkmark-circle' : 'ellipse-outline'} size={14} color={ok ? colors.green : colors.subtle} />
                <T size={12} color={ok ? colors.green : colors.muted}>
                  {label}
                </T>
              </View>
            ))}
          </View>
          <Field label="Confirm password" value={v.confirm} onChangeText={set('confirm')} secure autoCapitalize="none" autoComplete="new-password" textContentType="newPassword" error={errors.confirm} testID="partner-security-confirm" />
          <Button title="Change password" icon="key-outline" variant="brand" loading={busy} onPress={save} testID="partner-security-save" />
        </PCard>
        <Hint icon="shield-checkmark-outline">You stay signed in on this phone; your other sessions (Master Admin in a browser, other phones) are signed out. Forgot your password? Ask the platform owner to set a new one.</Hint>
      </View>
    </PartnerScreen>
  );
}
