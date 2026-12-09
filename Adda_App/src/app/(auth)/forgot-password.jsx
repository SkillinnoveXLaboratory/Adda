import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AuthHeading, AuthShell, FormError, LineField, PrimaryAuthButton, StrengthMeter } from '../../components/AuthKit';
import { CodeInput } from '../../components/CodeInput';
import { T } from '../../components/Text';
import { useToast } from '../../context/toast';
import { useAction } from '../../hooks/useApi';
import { api } from '../../lib/api';
import { emailError, isValidEmail, passwordError, passwordStrength } from '../../lib/validation';
import { colors } from '../../theme';
import { useCountdown } from '../../hooks/useCountdown';

/**
 * Forgot password (skills/email-otp-auth): 1) email → a 6-digit code is emailed (the answer is the same whether the
 * account exists or not), 2) code + new password. Every device is signed out afterwards.
 */
export default function ForgotPassword() {
  const p = useLocalSearchParams();
  const toast = useToast();
  const [step, setStep] = useState(1);
  const [email, setEmail] = useState(String(p.email || ''));
  const [sent, setSent] = useState(null); // { challengeId, email }
  const [code, setCode] = useState('');
  const [pw, setPw] = useState({ password: '', confirm: '' });
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [left, setLeft] = useCountdown(0);

  const [send, sending] = useAction(async () => {
    const e = emailError(email);
    setErrors({ email: e });
    setFormError(null);
    if (e) return;
    try {
      const r = await api('/auth/password/forgot', { method: 'POST', auth: false, body: { email: email.trim().toLowerCase() } });
      setSent({ challengeId: String(r.challengeId), email: r.email });
      setCode('');
      setLeft(r.resendInSeconds || 45);
      setStep(2);
    } catch (err) {
      setFormError(err.message);
    }
  });

  const [reset, resetting] = useAction(async () => {
    const e = {
      code: /^\d{6}$/.test(code) ? null : 'Enter the 6-digit code from the email',
      password: passwordError(pw.password),
      confirm: pw.confirm !== pw.password ? 'Passwords do not match' : null,
    };
    setErrors(e);
    setFormError(null);
    if (e.code || e.password || e.confirm) return;
    try {
      await api('/auth/password/reset-otp', { method: 'POST', auth: false, body: { challengeId: sent.challengeId, code, password: pw.password } });
      toast.success('Password changed. Sign in with your new password.');
      router.replace('/login');
    } catch (err) {
      if (err.code === 'OTP_INCORRECT') setErrors((x) => ({ ...x, code: err.message }));
      else if (/password/i.test(err.message) && !err.code?.startsWith('OTP')) setErrors((x) => ({ ...x, password: err.message }));
      else setFormError(`${err.message}${['OTP_INVALID', 'OTP_EXPIRED', 'OTP_LOCKED'].includes(err.code) ? ' Tap “Send a new code”.' : ''}`);
    }
  });

  const back = () => (step === 2 ? (setStep(1), setFormError(null)) : router.canGoBack() ? router.back() : router.replace('/login'));

  return (
    <AuthShell>
      <Pressable onPress={back} accessibilityRole="button" accessibilityLabel="Back" hitSlop={10} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 14, alignSelf: 'flex-start', minHeight: 44 }}>
        <Ionicons name="arrow-back" size={18} color={colors.navy} />
        <T weight="semibold" size={13} color={colors.navy}>
          Back
        </T>
      </Pressable>
      {step === 1 ? (
        <>
          <AuthHeading lead="Forgot your" strong="password?" sub="Enter your account email. We’ll send you a 6-digit code to set a new password." />
          <View style={{ gap: 16, marginTop: 20 }} testID="forgot-email-step">
            <LineField
              label="Email"
              icon="mail-outline"
              value={email}
              onChangeText={(v) => (setEmail(v), setErrors({}))}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              placeholder="name@example.com"
              maxLength={200}
              valid={isValidEmail(email)}
              error={errors.email}
              returnKeyType="send"
              onSubmitEditing={send}
            />
            <FormError message={formError} />
            <PrimaryAuthButton title="Send code" onPress={send} loading={sending} />
          </View>
        </>
      ) : (
        <>
          <AuthHeading lead="Set a new" strong="password" sub={`If ${sent?.email || 'this email'} has a NIVASA account, a code is on its way. It works for 10 minutes.`} />
          <View style={{ gap: 16, marginTop: 20 }} testID="forgot-reset-step">
            <CodeInput value={code} onChange={(v) => (setCode(v), setErrors((x) => ({ ...x, code: null })))} error={errors.code} label="Reset code" />
            <LineField label="New password" value={pw.password} onChangeText={(v) => (setPw((x) => ({ ...x, password: v })), setErrors((x) => ({ ...x, password: null })))} secure autoCapitalize="none" autoComplete="new-password" textContentType="newPassword" placeholder="At least 10 characters" error={errors.password} />
            <StrengthMeter score={pw.password ? Math.max(1, passwordStrength(pw.password)) : 0} />
            <LineField label="Confirm new password" value={pw.confirm} onChangeText={(v) => (setPw((x) => ({ ...x, confirm: v })), setErrors((x) => ({ ...x, confirm: null })))} secure autoCapitalize="none" placeholder="Re-enter the password" error={errors.confirm} returnKeyType="go" onSubmitEditing={reset} />
            <FormError message={formError} />
            <PrimaryAuthButton title="Save new password" onPress={reset} loading={resetting} />
            <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, minHeight: 44 }}>
              {left > 0 ? (
                <T size={12.5} weight="semibold" color={colors.muted}>
                  Send again in {left}s
                </T>
              ) : (
                <Pressable onPress={send} disabled={sending} accessibilityRole="button" hitSlop={8} style={{ minHeight: 44, justifyContent: 'center' }}>
                  <T size={12.5} weight="bold" color={colors.link}>
                    {sending ? 'Sending…' : 'Send a new code'}
                  </T>
                </Pressable>
              )}
            </View>
            <T size={11} color="#94a3b8" style={{ textAlign: 'center', lineHeight: 16 }}>
              After the change you’re signed out on every phone.
            </T>
          </View>
        </>
      )}
    </AuthShell>
  );
}
