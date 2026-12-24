import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AuthHeading, AuthShell, FormError, LineField, PrimaryAuthButton } from '../../components/AuthKit';
import { T } from '../../components/Text';
import { Hint } from '../../components/ui';
import { useAuth } from '../../context/auth';
import { useAction } from '../../hooks/useApi';
import { colors } from '../../theme';

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Clear messages for the partner sign-in refusals (skills/partner-app). */
const MESSAGES = {
  ACCOUNT_DISABLED: 'This partner account has been switched off. Contact the platform owner.',
};

/**
 * Partners (Master Admin sub-admins) sign in with the email and password the platform owner created for them.
 * The session opens only the Partner screens, each shown by the partner's permissions.
 */
export default function PartnerLogin() {
  const { partnerLogin } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);

  const [submit, busy] = useAction(async () => {
    const e = { email: EMAIL_RX.test(email.trim()) ? null : 'Enter your partner email', password: password ? null : 'Enter your password' };
    setErrors(e);
    setFormError(null);
    if (e.email || e.password) return;
    try {
      const r = await partnerLogin(email, password);
      if (r?.otpRequired) router.push({ pathname: '/verify-code', params: { challengeId: String(r.challengeId), email: r.email, kind: 'partner', resendIn: String(r.resendInSeconds || 45) } });
    } catch (err) {
      setFormError(MESSAGES[err.code] || err.message);
    }
  });

  const back = () => router.replace('/login');

  return (
    <AuthShell
      footer={
        <T size={10.5} color="#94a3b8" style={{ textAlign: 'center', lineHeight: 16 }}>
          Partner accounts are created by the NIVASA platform owner. You see only the areas you’ve been given.
        </T>
      }
    >
      <Pressable onPress={back} accessibilityRole="button" accessibilityLabel="Back to member sign-in" hitSlop={10} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 14, alignSelf: 'flex-start', minHeight: 44 }}>
        <Ionicons name="arrow-back" size={18} color={colors.navy} />
        <T weight="semibold" size={13} color={colors.navy}>
          Back
        </T>
      </Pressable>
      <AuthHeading lead="Partner" strong="sign-in" sub="For NIVASA partners who help run the platform." />
      <View style={{ gap: 14, marginTop: 18 }} testID="partner-login-form">
        <LineField
          label="Email"
          icon="mail-outline"
          value={email}
          onChangeText={(v) => {
            setEmail(v);
            if (errors.email) setErrors((x) => ({ ...x, email: null }));
          }}
          keyboardType="email-address"
          autoCapitalize="none"
          autoComplete="email"
          textContentType="username"
          placeholder="you@company.in"
          maxLength={160}
          error={errors.email}
          returnKeyType="next"
        />
        <LineField
          label="Password"
          value={password}
          onChangeText={(v) => {
            setPassword(v);
            if (errors.password) setErrors((x) => ({ ...x, password: null }));
          }}
          secure
          autoCapitalize="none"
          autoComplete="password"
          textContentType="password"
          placeholder="Your password"
          error={errors.password}
          returnKeyType="go"
          onSubmitEditing={submit}
        />
        <FormError message={formError} />
        <PrimaryAuthButton title="Sign in as partner" onPress={submit} loading={busy} />
        <Hint icon="shield-checkmark-outline">Forgot your password? Ask the platform owner to set a new one.</Hint>
      </View>
    </AuthShell>
  );
}
