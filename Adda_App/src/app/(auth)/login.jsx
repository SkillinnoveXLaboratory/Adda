import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { AuthHeading, AuthShell, FormError, LineField, OrDivider, OutlineAuthButton, PrimaryAuthButton } from '../../components/AuthKit';
import { T } from '../../components/Text';
import { TextLink } from '../../components/ui';
import { useAuth } from '../../context/auth';
import { useAction } from '../../hooks/useApi';
import { emailError, isValidEmail } from '../../lib/validation';
import { colors } from '../../theme';

/** Sign-in kinds. Member is the main form; Vendor / Delivery are chosen with the buttons under "Create New Account". */
const KINDS = {
  member: { label: 'Member', icon: 'people', heading: 'Welcome back', sub: 'Sign in with your email and password.' },
  vendor: { label: 'Vendor', icon: 'briefcase', heading: 'Vendor login', sub: 'Sign in to your NIVASA vendor account.' },
  delivery: { label: 'Delivery', icon: 'bicycle', heading: 'Delivery login', sub: 'Sign in with the email and password your shop gave you.' },
};

const FOOTER = {
  member: 'Your society office verifies every new resident before access is granted.',
  vendor: 'Vendors are verified by NIVASA (KYC) before they can list properties or services.',
  delivery: 'Delivery partner accounts are created by the shop you deliver for.',
};

/**
 * Sign-in: email + password, then (when the server asks) the 6-digit code emailed to the account
 * (skills/email-otp-auth). Member by default; "Vendor login" / "Delivery login" below "Create New Account" switch the form.
 */
export default function Login() {
  const { signIn } = useAuth();
  const [accountType, setAccountType] = useState('member');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const delivery = accountType === 'delivery';

  const [submit, busy] = useAction(async () => {
    const next = { email: emailError(email), password: password ? null : 'Enter your password' };
    setErrors(next);
    setFormError(null);
    if (next.email || next.password) return;
    try {
      const r = await signIn(email, password, accountType);
      // Second step: the code emailed to the account. Otherwise the navigator moves on by itself.
      if (r?.otpRequired) router.push({ pathname: '/verify-code', params: { challengeId: String(r.challengeId), email: r.email, kind: 'app', resendIn: String(r.resendInSeconds || 45) } });
    } catch (err) {
      if (err.code === 'ACCOUNT_TYPE_MISMATCH') {
        // Offer the right switch instead of a dead end: flip it and say why.
        setAccountType(err.accountType);
        setFormError(err.message);
      } else {
        setFormError(err.code === 'PASSWORD_LOGIN_DISABLED' ? 'Password sign-in is not enabled on the server yet. Please contact your society office.' : err.message);
      }
    }
  });

  return (
    <AuthShell
      footer={
        <View style={{ alignItems: 'center', gap: 2 }}>
          <T size={10.5} color="#94a3b8" style={{ textAlign: 'center', lineHeight: 16 }}>
            {FOOTER[accountType]}
          </T>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', columnGap: 14 }}>
            <TextLink title="Gate staff sign-in" color={colors.muted} size={12} onPress={() => router.replace('/gate-login')} />
            <TextLink title="Partner sign-in" color={colors.muted} size={12} onPress={() => router.replace('/partner-login')} />
          </View>
        </View>
      }
    >
      <AuthHeading lead={KINDS[accountType].heading} strong="" sub={KINDS[accountType].sub} />
      <View style={{ gap: 14, marginTop: 18 }}>
        <LineField
          label="Email"
          icon="mail-outline"
          value={email}
          onChangeText={(v) => {
            setEmail(v);
            if (errors.email) setErrors((e) => ({ ...e, email: null }));
          }}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="username"
          placeholder="name@example.com"
          maxLength={200}
          valid={isValidEmail(email)}
          error={errors.email}
          returnKeyType="next"
          testID="login-email"
        />
        <LineField
          label="Password"
          value={password}
          onChangeText={(v) => {
            setPassword(v);
            if (errors.password) setErrors((e) => ({ ...e, password: null }));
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
        <View style={{ alignItems: 'flex-end' }}>
          <TextLink title="Forgot Password?" color={colors.link} size={11.5} onPress={() => router.push({ pathname: '/forgot-password', params: email ? { email: email.trim() } : {} })} />
        </View>
        <FormError message={formError} />
        <PrimaryAuthButton title="Login" onPress={submit} loading={busy} />
        <OrDivider />
        {!delivery ? <OutlineAuthButton title={accountType === 'vendor' ? 'Register as a Vendor' : 'Create New Account'} onPress={() => router.replace({ pathname: '/register', params: { type: accountType } })} /> : null}
        {/* The other sign-in kinds (Vendor / Delivery, or back to Member). */}
        <View style={styles.kinds} accessibilityRole="radiogroup" accessibilityLabel="Sign in as">
          {Object.keys(KINDS)
            .filter((k) => k !== accountType)
            .map((k) => (
              <Pressable key={k} onPress={() => (setAccountType(k), setFormError(null), setErrors({}))} accessibilityRole="button" accessibilityLabel={`${KINDS[k].label} login`} style={({ pressed }) => [styles.kind, pressed && { backgroundColor: '#f8fafc' }]} testID={`login-as-${k}`}>
                <Ionicons name={KINDS[k].icon} size={16} color={colors.gold} />
                <T weight="bold" size={13} color="#334155" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85} style={{ flexShrink: 1 }}>
                  {`${KINDS[k].label} login`}
                </T>
              </Pressable>
            ))}
        </View>
      </View>
    </AuthShell>
  );
}

const styles = StyleSheet.create({
  kinds: { flexDirection: 'row', gap: 10 },
  kind: { flex: 1, minHeight: 48, borderRadius: 12, borderWidth: 1, borderColor: '#cbd5e1', backgroundColor: '#ffffff', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 10 },
});
