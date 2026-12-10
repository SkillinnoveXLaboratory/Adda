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
 * Forgot password (skills/email-otp-auth), three steps:
 *  1) email → a 6-digit code is emailed (the answer is the same whether the account exists or not);
 *  2) verify the code (POST /auth/password/verify-otp) — only a right code moves on, and returns a one-time token;
 *  3) new password with that token (POST /auth/password/reset-otp). Every device is signed out afterwards.
 */
export default function ForgotPassword() {
  const p = useLocalSearchParams();
  const toast = useToast();
  const [step, setStep] = useState(1);
  const [email, setEmail] = useState(String(p.email || ''));
  const [sent, setSent] = useState(null); // { challengeId, email }
  const [resetToken, setResetToken] = useState(null);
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
      setResetToken(null);
      setLeft(r.resendInSeconds || 45);
      setStep(2);
    } catch (err) {
      setFormError(err.message);
    }
  });

  const [verify, verifying] = useAction(async (value = code) => {
    if (!/^\d{6}$/.test(value)) return setErrors({ code: 'Enter the 6-digit code from the email' });
    setErrors({});
    setFormError(null);
    try {
      const r = await api('/auth/password/verify-otp', { method: 'POST', auth: false, body: { challengeId: sent.challengeId, code: value } });
      setResetToken(r.resetToken);
      setPw({ password: '', confirm: '' });
      setStep(3);
    } catch (err) {
      if (err.code === 'OTP_INCORRECT') setErrors({ code: err.message });
      else {
        if (['OTP_INVALID', 'OTP_EXPIRED', 'OTP_LOCKED'].includes(err.code)) setCode('');
        setFormError(`${err.message}${['OTP_INVALID', 'OTP_EXPIRED', 'OTP_LOCKED'].includes(err.code) && left <= 0 ? ' Tap “Send a new code”.' : ''}`);
      }
    }
  });

  const [reset, resetting] = useAction(async () => {
    const e = { password: passwordError(pw.password), confirm: pw.confirm !== pw.password ? 'Passwords do not match' : null };
    setErrors(e);
    setFormError(null);
    if (e.password || e.confirm) return;
    try {
      await api('/auth/password/reset-otp', { method: 'POST', auth: false, body: { resetToken, password: pw.password } });
      toast.success('Password changed. Sign in with your new password.');
      router.replace('/login');
    } catch (err) {
      if (err.code === 'RESET_EXPIRED') {
        // The verified code timed out (15 min) or was used: start again from the email step.
        toast.error(err.message);
        setResetToken(null);
        setCode('');
        setStep(1);
      } else if (/password/i.test(err.message)) setErrors((x) => ({ ...x, password: err.message }));
      else setFormError(err.message);
    }
  });

  const back = () => {
    setFormError(null);
    setErrors({});
    if (step === 3) return (setResetToken(null), setCode(''), setStep(1)); // the verified code is used up: start over
    if (step === 2) return setStep(1);
    return router.canGoBack() ? router.back() : router.replace('/login');
  };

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
      ) : step === 2 ? (
        <>
          <AuthHeading lead="Check your" strong="email" sub={`If ${sent?.email || 'this email'} has a NIVASA account, we sent it a 6-digit code. It works for 10 minutes.`} />
          <View style={{ gap: 16, marginTop: 20 }} testID="forgot-code-step">
            <CodeInput value={code} onChange={(v) => (setCode(v), setErrors({}))} onComplete={(v) => verify(v)} error={errors.code} label="Reset code" testID="forgot-code-input" />
            <FormError message={formError} />
            <PrimaryAuthButton title="Verify code" onPress={() => verify()} loading={verifying} />
            <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, minHeight: 44 }}>
              <T size={12.5} color={colors.muted}>
                Didn’t get it?
              </T>
              {left > 0 ? (
                <T size={12.5} weight="semibold" color={colors.muted} accessibilityLiveRegion="polite">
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
              Check your spam folder too. Never share this code.
            </T>
          </View>
        </>
      ) : (
        <>
          <AuthHeading lead="Set a new" strong="password" sub="Code verified. Choose a new password for your account." />
          <View style={{ gap: 16, marginTop: 20 }} testID="forgot-password-step">
            <LineField label="New password" value={pw.password} onChangeText={(v) => (setPw((x) => ({ ...x, password: v })), setErrors((x) => ({ ...x, password: null })))} secure autoCapitalize="none" autoComplete="new-password" textContentType="newPassword" placeholder="At least 10 characters" error={errors.password} />
            <StrengthMeter score={pw.password ? Math.max(1, passwordStrength(pw.password)) : 0} />
            <LineField label="Confirm new password" value={pw.confirm} onChangeText={(v) => (setPw((x) => ({ ...x, confirm: v })), setErrors((x) => ({ ...x, confirm: null })))} secure autoCapitalize="none" placeholder="Re-enter the password" error={errors.confirm} returnKeyType="go" onSubmitEditing={reset} />
            <FormError message={formError} />
            <PrimaryAuthButton title="Save new password" onPress={reset} loading={resetting} />
            <T size={11} color="#94a3b8" style={{ textAlign: 'center', lineHeight: 16 }}>
              After the change you’re signed out on every phone.
            </T>
          </View>
        </>
      )}
    </AuthShell>
  );
}
