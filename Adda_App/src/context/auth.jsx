import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, session } from '../lib/api';
import { normalizePhone } from '../lib/validation';

const AuthContext = createContext(null);

/**
 * Session + profile state. status: 'booting' | 'signedOut' | 'signedIn' | 'offline'.
 * Three kinds of sign-in share this app:
 *  - members (accountType member): an approved membership unlocks the society area;
 *  - vendors (accountType vendor): the vendor area only, never a society;
 *  - gate staff (`role: 'gate'`, POST /auth/gate/login): only the (gate) screens — the server refuses gate sessions
 *    everywhere else (403 GATE_ACCOUNT), so their profile comes from GET /gate/me instead of /me;
 *  - delivery partners (accountType delivery): only the (delivery) screens (skills/delivery-partners).
 * Sign-in may answer { otpRequired, challengeId } (skills/email-otp-auth): the caller then shows the code screen and
 * calls verifyLoginCode.
 */
export function AuthProvider({ children, onSessionExpired }) {
  const [status, setStatus] = useState('booting');
  const [profile, setProfile] = useState(null);
  const [bootError, setBootError] = useState(null);
  const expiredRef = useRef(onSessionExpired);
  useEffect(() => {
    expiredRef.current = onSessionExpired;
  }, [onSessionExpired]);

  const applyProfile = useCallback(async (p) => {
    setProfile(p);
    if (p?.role === 'gate') return session.setSociety(null);
    const approved = (p?.memberships || []).filter((m) => m.status === 'approved' && m.society?.status !== 'suspended');
    const keep = approved.find((m) => String(m.society?._id) === session.societyId);
    await session.setSociety(keep ? keep.society._id : approved[0]?.society?._id || null);
  }, []);

  /** A gate session's profile: GET /gate/me → { user, gate }. */
  const fetchGateProfile = useCallback(async () => {
    const r = await api('/gate/me');
    return { role: 'gate', user: r.user, gate: r.gate, memberships: [] };
  }, []);

  const loadProfile = useCallback(async () => {
    const p = session.role === 'gate' ? await fetchGateProfile() : await api('/me');
    await applyProfile(p);
    return p;
  }, [applyProfile, fetchGateProfile]);

  /** Works out the session state from storage + server. Returns the outcome instead of setting state. */
  const resolveSession = useCallback(async () => {
    try {
      const has = await session.load();
      if (!has) return { status: 'signedOut' };
      return { status: 'signedIn', profile: session.role === 'gate' ? await fetchGateProfile() : await api('/me') };
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'NETWORK' || err.code === 'TIMEOUT' || err.status >= 500)) {
        return { status: 'offline', error: err };
      }
      await session.clear();
      return { status: 'signedOut' };
    }
  }, [fetchGateProfile]);

  const applyOutcome = useCallback(
    async (o) => {
      if (o.profile) await applyProfile(o.profile);
      setBootError(o.error || null);
      setStatus(o.status);
    },
    [applyProfile],
  );

  const boot = useCallback(() => {
    setBootError(null);
    setStatus('booting');
    return resolveSession().then(applyOutcome);
  }, [resolveSession, applyOutcome]);

  useEffect(() => {
    let alive = true;
    session.onEnded(() => {
      setProfile(null);
      setStatus('signedOut');
      expiredRef.current?.();
    });
    resolveSession().then((o) => alive && applyOutcome(o));
    return () => {
      alive = false;
    };
  }, [resolveSession, applyOutcome]);

  const finishSignIn = useCallback(
    async (result) => {
      await session.save(result);
      await session.setRole(null);
      await applyProfile({ user: result.user, vendor: result.vendor, delivery: result.delivery, wallet: result.wallet, memberships: result.memberships, staffRoles: result.staffRoles, needsProfile: result.needsProfile });
      setStatus('signedIn');
    },
    [applyProfile],
  );

  /** Stores a gate session (after the password, or after the email code). */
  const finishGateSignIn = useCallback(
    async (result) => {
      await session.save(result);
      await session.setRole('gate');
      await applyProfile({ role: 'gate', user: result.user, gate: result.gate, memberships: [] });
      setStatus('signedIn');
    },
    [applyProfile],
  );

  /** Email code step (sign-in 2nd step): a member / vendor / delivery session, or a gate session for kind 'gate'. */
  const verifyLoginCode = useCallback(
    async (challengeId, code, kind) => {
      const result = await api('/auth/login/verify', { method: 'POST', auth: false, body: { challengeId, code } });
      if (kind === 'gate') await finishGateSignIn(result);
      else await finishSignIn(result);
    },
    [finishSignIn, finishGateSignIn],
  );
  const resendLoginCode = useCallback((challengeId) => api('/auth/login/resend', { method: 'POST', auth: false, body: { challengeId } }), []);

  /**
   * Email + password sign-in with the Member / Vendor switch. The server refuses a mismatch with
   * 403 ACCOUNT_TYPE_MISMATCH (no session is created); `err.accountType` then holds the other type.
   */
  const signIn = useCallback(
    async (email, password, accountType) => {
      try {
        const result = await api('/auth/resident/login', { method: 'POST', auth: false, body: { email: email.trim().toLowerCase(), password, deviceName: 'NIVASA app', ...(accountType && { accountType }) } });
        if (result?.otpRequired) return result;
        await finishSignIn(result);
        return null;
      } catch (err) {
        if (err?.code === 'ACCOUNT_TYPE_MISMATCH') err.accountType = /delivery partner/i.test(err.message) ? 'delivery' : /"Vendor"/.test(err.message) ? 'vendor' : 'member';
        throw err;
      }
    },
    [finishSignIn],
  );

  /** Sign-up. Vendors may also send their shop name and shop location ({lat,lng,label?}). */
  const register = useCallback(
    async ({ name, email, phone, password, accountType = 'member', shopName, location }) => {
      const vendor = accountType === 'vendor';
      const body = {
        name: name.trim(),
        email: email.trim().toLowerCase(),
        phone: normalizePhone(phone),
        password,
        accountType,
        deviceName: 'NIVASA app',
        ...(vendor && shopName?.trim() && { shopName: shopName.trim() }),
        ...(vendor && location && { location }),
      };
      const result = await api('/auth/resident/register', { method: 'POST', auth: false, body });
      await finishSignIn(result);
    },
    [finishSignIn],
  );

  /** Gate staff sign-in (email + password). The session only reaches the (gate) screens. */
  const gateLogin = useCallback(
    async (email, password) => {
      const result = await api('/auth/gate/login', { method: 'POST', auth: false, body: { email: email.trim().toLowerCase(), password, deviceName: 'NIVASA app (gate)' } });
      if (result?.otpRequired) return result;
      await finishGateSignIn(result);
      return null;
    },
    [finishGateSignIn],
  );


  const signOut = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      // The local session is cleared regardless; the server session expires on its own.
    }
    await session.clear();
    setProfile(null);
    setStatus('signedOut');
  }, []);

  const value = useMemo(() => {
    const isGate = profile?.role === 'gate';
    const memberships = isGate ? [] : profile?.memberships || [];
    const approved = memberships.filter((m) => m.status === 'approved' && m.society?.status !== 'suspended');
    const isVendor = !isGate && profile?.user?.accountType === 'vendor';
    const isDelivery = !isGate && profile?.user?.accountType === 'delivery';
    const active = isVendor || isGate || isDelivery ? null : approved.find((m) => String(m.society?._id) === session.societyId) || approved[0] || null;
    return {
      status,
      bootError,
      retryBoot: boot,
      role: isGate ? 'gate' : isVendor ? 'vendor' : isDelivery ? 'delivery' : 'member',
      isGate,
      isDelivery,
      delivery: isDelivery ? profile?.delivery || null : null,
      gate: isGate ? profile?.gate || null : null,
      user: profile?.user || null,
      memberships,
      activeMembership: active,
      isMember: !!active,
      isVendor,
      accountType: isGate ? null : profile?.user?.accountType || 'member',
      vendor: isVendor ? profile?.vendor || null : null,
      // Member wallet: balance + the one-time “you got ₹50” popup (null for vendors, delivery partners, gatemen).
      wallet: isGate || isVendor || isDelivery ? null : profile?.wallet || null,
      pendingMembership: memberships.find((m) => m.status === 'pending') || null,
      signIn,
      register,
      gateLogin,
      verifyLoginCode,
      resendLoginCode,
      signOut,
      refreshProfile: loadProfile,
      selectSociety: async (id) => {
        await session.setSociety(id);
        setProfile((p) => ({ ...p }));
      },
    };
  }, [status, bootError, boot, profile, signIn, register, gateLogin, verifyLoginCode, resendLoginCode, signOut, loadProfile]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
};
