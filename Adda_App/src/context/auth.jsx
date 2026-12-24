import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, session } from '../lib/api';
import { normalizePhone } from '../lib/validation';
import { partnerCan } from '../lib/partner';

const AuthContext = createContext(null);

/**
 * Session + profile state. status: 'booting' | 'signedOut' | 'signedIn' | 'offline'.
 * Three kinds of sign-in share this app:
 *  - members (accountType member): an approved membership unlocks the society area;
 *  - vendors (accountType vendor): the vendor area only, never a society;
 *  - gate staff (`role: 'gate'`, POST /auth/gate/login): only the (gate) screens — the server refuses gate sessions
 *    everywhere else (403 GATE_ACCOUNT), so their profile comes from GET /gate/me instead of /me;
 *  - delivery partners (accountType delivery): only the (delivery) screens (skills/delivery-partners);
 *  - partners (Master Admin sub-admins, `role: 'partner'`, POST /auth/partner/login): only the (partner) screens, each
 *    shown by the partner's Master Admin permissions (skills/partner-app). The session is a panel session.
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
    if (p?.role === 'gate' || p?.role === 'partner') return session.setSociety(null);
    const approved = (p?.memberships || []).filter((m) => m.status === 'approved' && m.society?.status !== 'suspended');
    const keep = approved.find((m) => String(m.society?._id) === session.societyId);
    await session.setSociety(keep ? keep.society._id : approved[0]?.society?._id || null);
  }, []);

  /** A gate session's profile: GET /gate/me → { user, gate }. */
  const fetchGateProfile = useCallback(async () => {
    const r = await api('/gate/me');
    return { role: 'gate', user: r.user, gate: r.gate, memberships: [] };
  }, []);

  /** Profile for the stored session kind: gate → /gate/me; partner → /me marked as a partner; otherwise /me. */
  const fetchProfile = useCallback(async () => (session.role === 'gate' ? fetchGateProfile() : session.role === 'partner' ? { ...(await api('/me')), role: 'partner' } : api('/me')), [fetchGateProfile]);

  const loadProfile = useCallback(async () => {
    const p = await fetchProfile();
    await applyProfile(p);
    return p;
  }, [applyProfile, fetchProfile]);

  /** Works out the session state from storage + server. Returns the outcome instead of setting state. */
  const resolveSession = useCallback(async () => {
    try {
      const has = await session.load();
      if (!has) return { status: 'signedOut' };
      return { status: 'signedIn', profile: await fetchProfile() };
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'NETWORK' || err.code === 'TIMEOUT' || err.status >= 500)) {
        return { status: 'offline', error: err };
      }
      await session.clear();
      return { status: 'signedOut' };
    }
  }, [fetchProfile]);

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

  /** Stores a partner session (after the password, or after the email code). */
  const finishPartnerSignIn = useCallback(
    async (result) => {
      await session.save(result);
      await session.setRole('partner');
      await applyProfile({ role: 'partner', user: result.user, memberships: [], staffRoles: [] });
      setStatus('signedIn');
    },
    [applyProfile],
  );

  /** Email code step (sign-in 2nd step): a member / vendor / delivery session, a gate session for kind 'gate', a partner session for kind 'partner'. */
  const verifyLoginCode = useCallback(
    async (challengeId, code, kind) => {
      const result = await api('/auth/login/verify', { method: 'POST', auth: false, body: { challengeId, code } });
      if (kind === 'gate') await finishGateSignIn(result);
      else if (kind === 'partner') await finishPartnerSignIn(result);
      else await finishSignIn(result);
    },
    [finishSignIn, finishGateSignIn, finishPartnerSignIn],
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


  /** Partner (Master Admin sub-admin) sign-in: email + password, then the email code when the server asks. */
  const partnerLogin = useCallback(
    async (email, password) => {
      const result = await api('/auth/partner/login', { method: 'POST', auth: false, body: { email: email.trim().toLowerCase(), password, deviceName: 'NIVASA app (partner)' } });
      if (result?.otpRequired) return result;
      await finishPartnerSignIn(result);
      return null;
    },
    [finishPartnerSignIn],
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
    const isPartner = profile?.role === 'partner';
    const memberships = isGate || isPartner ? [] : profile?.memberships || [];
    const approved = memberships.filter((m) => m.status === 'approved' && m.society?.status !== 'suspended');
    const isVendor = !isGate && !isPartner && profile?.user?.accountType === 'vendor';
    const isDelivery = !isGate && !isPartner && profile?.user?.accountType === 'delivery';
    const permissions = isPartner ? profile?.user?.platformPermissions || [] : [];
    const active = isVendor || isGate || isDelivery || isPartner ? null : approved.find((m) => String(m.society?._id) === session.societyId) || approved[0] || null;
    return {
      status,
      bootError,
      retryBoot: boot,
      role: isGate ? 'gate' : isPartner ? 'partner' : isVendor ? 'vendor' : isDelivery ? 'delivery' : 'member',
      isGate,
      isPartner,
      /** Partner permission checks (same keys as Master Admin: `<area>.view` / `<area>.manage`, manage includes view). */
      partnerPermissions: permissions,
      canView: (area) => isPartner && partnerCan(permissions, area, 'view'),
      canManage: (area) => isPartner && partnerCan(permissions, area, 'manage'),
      isDelivery,
      delivery: isDelivery ? profile?.delivery || null : null,
      gate: isGate ? profile?.gate || null : null,
      user: profile?.user || null,
      memberships,
      activeMembership: active,
      isMember: !!active,
      isVendor,
      accountType: isGate || isPartner ? null : profile?.user?.accountType || 'member',
      vendor: isVendor ? profile?.vendor || null : null,
      // Member wallet: balance + the one-time “you got ₹50” popup (null for vendors, delivery partners, gatemen).
      wallet: isGate || isPartner || isVendor || isDelivery ? null : profile?.wallet || null,
      pendingMembership: memberships.find((m) => m.status === 'pending') || null,
      signIn,
      register,
      gateLogin,
      partnerLogin,
      verifyLoginCode,
      resendLoginCode,
      signOut,
      refreshProfile: loadProfile,
      selectSociety: async (id) => {
        await session.setSociety(id);
        setProfile((p) => ({ ...p }));
      },
    };
  }, [status, bootError, boot, profile, signIn, register, gateLogin, partnerLogin, verifyLoginCode, resendLoginCode, signOut, loadProfile]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
};
