import { useState } from 'react';
import { Pressable, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AuthHeading, AuthShell, FormError, PrimaryAuthButton } from '../../components/AuthKit';
import { CodeInput } from '../../components/CodeInput';
import { T } from '../../components/Text';
import { useAuth } from '../../context/auth';
import { useToast } from '../../context/toast';
import { useAction } from '../../hooks/useApi';
import { useCountdown } from '../../hooks/useCountdown';
import { colors } from '../../theme';

/**
 * Sign-in step 2 (skills/email-otp-auth): the 6-digit code emailed to the account. kind 'app' (member / vendor /
 * delivery) or 'gate'. Resend after the cooldown gives a new challenge; the server says how many tries are left.
 */
export default function VerifyCode() {
  const p = useLocalSearchParams();
  const { verifyLoginCode, resendLoginCode } = useAuth();
  const toast = useToast();
  const [challengeId, setChallengeId] = useState(String(p.challengeId || ''));
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [formError, setFormError] = useState(null);
  const [left, setLeft] = useCountdown(Number(p.resendIn) || 45);
  const kind = p.kind === 'gate' || p.kind === 'partner' ? p.kind : 'app';
  const back = () => (router.canGoBack() ? router.back() : router.replace(kind === 'gate' ? '/gate-login' : kind === 'partner' ? '/partner-login' : '/login'));

  const [verify, busy] = useAction(async (value = code) => {
    if (!/^\d{6}$/.test(value)) return setError('Enter the 6-digit code from the email');
    setError(null);
    setFormError(null);
    try {
      await verifyLoginCode(challengeId, value, kind);
      // Signed in: the navigator moves on by itself.
    } catch (err) {
      if (err.code === 'OTP_INCORRECT') setError(err.message);
      else if (['OTP_INVALID', 'OTP_EXPIRED', 'OTP_LOCKED'].includes(err.code)) {
        setCode('');
        setFormError(`${err.message}${left > 0 ? '' : ' Tap “Send a new code”.'}`);
      } else setFormError(err.message);
    }
  });

  const [resend, resending] = useAction(async () => {
    setError(null);
    setFormError(null);
    try {
      const r = await resendLoginCode(challengeId);
      setChallengeId(String(r.challengeId));
      setCode('');
      setLeft(r.resendInSeconds || 45);
      toast.success(`New code sent to ${r.email || p.email}`);
    } catch (err) {
      if (err.code === 'OTP_INVALID') {
        toast.error('Please sign in again to get a new code.');
        back();
      } else setFormError(err.message);
    }
  });

  return (
    <AuthShell>
      <Pressable onPress={back} accessibilityRole="button" accessibilityLabel="Back to sign-in" hitSlop={10} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 14, alignSelf: 'flex-start', minHeight: 44 }}>
        <Ionicons name="arrow-back" size={18} color={colors.navy} />
        <T weight="semibold" size={13} color={colors.navy}>
          Back
        </T>
      </Pressable>
      <AuthHeading lead="Check your" strong="email" sub={`We sent a 6-digit code to ${p.email || 'your email'}. It works for 10 minutes.`} />
      <View style={{ gap: 16, marginTop: 20 }} testID="verify-code-form">
        <CodeInput value={code} onChange={(v) => (setCode(v), setError(null))} onComplete={(v) => verify(v)} error={error} label="Sign-in code" testID="verify-code-input" />
        <FormError message={formError} />
        <PrimaryAuthButton title="Verify & sign in" onPress={() => verify()} loading={busy} />
        <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, minHeight: 44 }}>
          <T size={12.5} color={colors.muted}>
            Didn’t get it?
          </T>
          {left > 0 ? (
            <T size={12.5} weight="semibold" color={colors.muted} accessibilityLiveRegion="polite">
              Send again in {left}s
            </T>
          ) : (
            <Pressable onPress={resend} disabled={resending} accessibilityRole="button" hitSlop={8} style={{ minHeight: 44, justifyContent: 'center' }} testID="verify-code-resend">
              <T size={12.5} weight="bold" color={colors.link}>
                {resending ? 'Sending…' : 'Send a new code'}
              </T>
            </Pressable>
          )}
        </View>
        <T size={11} color="#94a3b8" style={{ textAlign: 'center', lineHeight: 16 }}>
          Check your spam folder too. Never share this code — NIVASA staff will never ask for it.
        </T>
      </View>
    </AuthShell>
  );
}
