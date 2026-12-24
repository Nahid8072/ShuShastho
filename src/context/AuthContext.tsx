import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ApiError, hasAuthToken, isBackendConfigured, setBackendRole } from '../services/api';
import {
  AuthError,
  clearAuthToken,
  changePassword as serviceChangePassword,
  demoLogin,
  displayName,
  getDemoProfile,
  getMe,
  login as serviceLogin,
  refreshMe,
  register,
  restoreAuthToken,
  updateMe,
  type AuthErrorCode,
  type Profile,
} from '../services/data';
import { DEMO_STAFF, Localized } from '../services/mock';

/**
 * Accounts (frontend demo, local storage; the same calls can go to the backend later):
 * - Sign up: role → details → SMS code (verified by the server; 123456 in pure demo mode) → account created →
 *   that role's home.
 * - Log in: phone or email + password only (no code). Stay logged in: the saved session opens the role's home on the next
 *   app start (no login, no OTP) until Log out.
 * - Demo accounts (password demo123) and the hidden role switcher keep the pitch quick.
 */
export type Role = 'patient' | 'doctor' | 'receptionist' | 'hospitalAdmin' | 'superAdmin';

export const ROLES: readonly Role[] = ['patient', 'doctor', 'receptionist', 'hospitalAdmin', 'superAdmin'];

/**
 * Roles a person can sign up as. Staff accounts see other people's health data, so a self-registered doctor,
 * front desk or hospital admin starts "pending": they only see a "waiting for approval" screen until
 * the super admin (or their hospital's admin) approves them. The super admin is never self-registered.
 */
export const SIGNUP_ROLES: readonly Role[] = ['patient', 'doctor', 'receptionist', 'hospitalAdmin'];

/** True when this staff account still waits for an admin, or was rejected (it gets the pending screen only). */
export function awaitingApproval(profile: Profile | null): boolean {
  return profile !== null && profile.role !== 'patient' && (profile.approval ?? 'approved') !== 'approved';
}

/** True when this login was created by the hospital admin and still has its one-time temporary password. */
export function mustSetPassword(profile: Profile | null): boolean {
  return profile !== null && profile.mustChangePassword === true;
}

/** Admin dashboards are laid out for wide screens, so the demo switcher only offers them on web. */
export const WEB_ONLY_ROLES: readonly Role[] = ['hospitalAdmin', 'superAdmin'];
export const VISIBLE_ROLES: readonly Role[] = ROLES.filter((role) => Platform.OS === 'web' || !WEB_ONLY_ROLES.includes(role));

export type { Profile };
export { EMPTY_PROFILE } from '../services/data';

export type LoginResult =
  | { ok: true }
  | { ok: false; reason: 'invalid' }
  /** The hospital admin deactivated this account. */
  | { ok: false; reason: 'inactive' }
  /** The server could not be reached or failed (network, timeout, 5xx): nothing was signed in. */
  | { ok: false; reason: 'unavailable' };

export type Session = {
  role: Role;
  phone: string;
  /** Display name (not localized for real users; the demo accounts have both languages). */
  name: Localized;
};

const SESSION_KEY = 'shushastho.session';

type AuthContextValue = {
  /** False until the saved session has been read (avoids flashing the login screen). */
  ready: boolean;
  session: Session | null;
  /** Profile of the signed-in user (null for the demo super-admin, who has no account). */
  profile: Profile | null;
  /** Phone/email + password for the chosen role. Fails when the details are wrong or the account has another role. */
  login: (identifier: string, password: string) => Promise<LoginResult>;
  /**
   * Create the account and sign in, with the token from verifyCode('signup'). Resolves to an error code when the
   * phone/email is already used, 'verification_expired' when the phone must be verified again, or 'unavailable'
   * when the server could not be reached or failed (no account is created then).
   */
  signUp: (profile: Profile, password: string, verificationToken: string) => Promise<AuthErrorCode | 'verification_expired' | 'unavailable' | null>;
  updateProfile: (patch: Partial<Profile>) => Promise<void>;
  /** Re-read the account from the server (e.g. has an admin approved me?). Throws ApiError when offline. */
  refreshProfile: () => Promise<void>;
  /** False when the current password is wrong. */
  changePassword: (current: string, next: string) => Promise<boolean>;
  /**
   * Demo role switcher: jump straight into a role without logging in again. With a backend this signs in as the
   * seeded account of that role (a real server session); resolves to false when that failed (see switchError).
   */
  switchRole: (role: Role) => Promise<boolean>;
  /** Why the last role switch failed (server unreachable ...), or null. */
  switchError: unknown;
  signOut: () => void;
  switcherOpen: boolean;
  openSwitcher: () => void;
  closeSwitcher: () => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function persist(key: string, value: unknown | null) {
  const job = value === null ? AsyncStorage.removeItem(key) : AsyncStorage.setItem(key, JSON.stringify(value));
  job.catch(() => undefined);
}

function sessionFor(profile: Profile): Session {
  return { role: profile.role, phone: profile.phone, name: displayName(profile) };
}

export function AuthProvider({ children }: React.PropsWithChildren) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [ready, setReady] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  // Keep the API's demo-login role in step with the session (set during render so child effects see it).
  setBackendRole(session?.role);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await restoreAuthToken();
        const saved = await AsyncStorage.getItem(SESSION_KEY);
        if (!saved) return;
        const parsed = JSON.parse(saved) as Session;
        // With a backend a session is only valid with its server token. Without it the user logs in again: the
        // app never falls back to another (demo) account's data.
        if (isBackendConfigured() && !hasAuthToken()) return;
        const me = await getMe(parsed.phone);
        if (!active) return;
        // Stay logged in. A saved session whose account no longer exists is dropped (except the account-less demo admin).
        if (me) {
          setProfile(me);
          setSession(parsed);
        } else if (parsed.role === 'superAdmin' && !isBackendConfigured()) {
          setSession(parsed);
        }
      } catch {
        // Fall through to the login screen.
      } finally {
        if (active) setReady(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const start = useCallback((me: Profile | null, next: Session) => {
    setProfile(me);
    setSession(next);
    persist(SESSION_KEY, next);
  }, []);

  const login = useCallback(
    async (identifier: string, password: string): Promise<LoginResult> => {
      let me: Profile | null;
      try {
        me = await serviceLogin(identifier, password);
      } catch (error) {
        if (error instanceof ApiError && error.code === 'account_inactive') return { ok: false, reason: 'inactive' };
        if (error instanceof ApiError) return { ok: false, reason: 'unavailable' };
        throw error;
      }
      if (!me) return { ok: false, reason: 'invalid' };
      // The account's own role (chosen at sign-up, or set for staff) decides which home opens.
      start(me, sessionFor(me));
      return { ok: true };
    },
    [start],
  );

  const signUp = useCallback(
    async (newProfile: Profile, password: string, verificationToken: string) => {
      try {
        const created = await register(newProfile, password, verificationToken);
        start(created, sessionFor(created));
        return null;
      } catch (error) {
        if (error instanceof AuthError) return error.code;
        if (error instanceof ApiError && error.code === 'otp_token_invalid') return 'verification_expired';
        if (error instanceof ApiError) return 'unavailable';
        throw error;
      }
    },
    [start],
  );

  const updateProfile = useCallback(
    async (patch: Partial<Profile>) => {
      if (!session) return;
      const updated = await updateMe(session.phone, patch);
      if (!updated) return;
      setProfile(updated);
      const next = sessionFor(updated);
      setSession(next);
      persist(SESSION_KEY, next);
    },
    [session],
  );

  const phone = session?.phone;
  const refreshProfile = useCallback(async () => {
    if (!phone) return;
    const fresh = await refreshMe(phone);
    if (fresh) setProfile(fresh);
  }, [phone]);

  const changePassword = useCallback(
    async (current: string, next: string) => (session ? serviceChangePassword(session.phone, current, next) : false),
    [session],
  );

  const [switchError, setSwitchError] = useState<unknown>(null);
  const switchRole = useCallback(
    async (role: Role) => {
      setSwitchError(null);
      if (isBackendConfigured()) {
        // A real session of the seeded account: every screen then reads that account's rows from the server.
        try {
          const me = await demoLogin(role);
          setSwitcherOpen(false);
          start(me, sessionFor(me));
          return true;
        } catch (error) {
          setSwitchError(error); // the switcher stays open with the reason and the current user stays signed in
          return false;
        }
      }
      // Pure demo (no backend): the accounts on this device.
      setSwitcherOpen(false);
      clearAuthToken();
      const demo = getDemoProfile(role);
      if (demo) {
        // Read the saved copy so a demo account edited earlier keeps its changes.
        const me = await getMe(demo.phone);
        start(me ?? demo, sessionFor(me ?? demo));
      } else {
        start(null, { role, phone: '', name: DEMO_STAFF.superAdmin });
      }
      return true;
    },
    [start],
  );

  const signOut = useCallback(() => {
    setSession(null);
    setProfile(null);
    persist(SESSION_KEY, null);
    clearAuthToken();
  }, []);
  const openSwitcher = useCallback(() => {
    setSwitchError(null);
    setSwitcherOpen(true);
  }, []);
  const closeSwitcher = useCallback(() => setSwitcherOpen(false), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      ready, session, profile, login, signUp, updateProfile, refreshProfile, changePassword, switchRole, switchError,
      signOut, switcherOpen, openSwitcher, closeSwitcher,
    }),
    [ready, session, profile, login, signUp, updateProfile, refreshProfile, changePassword, switchRole, switchError, signOut, switcherOpen, openSwitcher, closeSwitcher],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within AuthProvider');
  return context;
}

/** Same as useAuth but returns null outside the provider (used by the logo's hidden long-press). */
export function useOptionalAuth() {
  return useContext(AuthContext);
}
