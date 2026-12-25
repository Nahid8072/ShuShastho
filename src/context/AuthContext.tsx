import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import { ApiError, hasAuthToken, isBackendConfigured, setBackendRole } from '../services/api';
import {
  AuthError,
  clearAuthToken,
  changePassword as serviceChangePassword,
  displayName,
  getMe,
  login as serviceLogin,
  refreshMe,
  register,
  restoreAuthToken,
  updateMe,
  type AuthErrorCode,
  type Profile,
} from '../services/data';
import type { Localized } from '../services/mock';
import { setLocalUser } from '../services/notifications';

/**
 * Accounts (frontend demo, local storage; the same calls can go to the backend later):
 * - Sign up: role → details → SMS code (verified by the server; 123456 in pure demo mode) → account created →
 *   that role's home.
 * - Log in: phone or email + password only (no code). Stay logged in: the saved session opens the role's home on the next
 *   app start (no login, no OTP) until Log out. Exception: a web link straight to the login or sign-up page shows that
 *   page; the saved session stays stored until someone logs in there.
 * - Demo accounts (password demo123) sign in like everyone else; there is no role switcher.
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

const AUTH_PATHS = ['/login', '/signup', '/forgot-password'];

/** True when the web app was opened directly on a login or sign-up page (e.g. the landing page's Log in button). */
function openedOnAuthPage(): boolean {
  return Platform.OS === 'web' && AUTH_PATHS.includes(window.location.pathname.replace(/\/+$/, ''));
}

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
  signOut: () => void;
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
  // Keep the API's demo-login role in step with the session (set during render so child effects see it).
  setBackendRole(session?.role);
  setLocalUser(session?.phone);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        // The person asked for the login form: don't sign them in to whichever account was used here last.
        if (openedOnAuthPage()) return;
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

  const signOut = useCallback(() => {
    setSession(null);
    setProfile(null);
    persist(SESSION_KEY, null);
    clearAuthToken();
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      ready, session, profile, login, signUp, updateProfile, refreshProfile, changePassword, signOut,
    }),
    [ready, session, profile, login, signUp, updateProfile, refreshProfile, changePassword, signOut],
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
