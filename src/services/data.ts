import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ApiError,
  apiChangePassword,
  apiDecideStaff,
  apiGetMe,
  apiPendingStaff,
  apiLogin,
  apiRegister,
  apiResetPassword,
  apiSendOtp,
  apiVerifyOtp,
  apiUpdateMe,
  cancelAppointmentApi,
  createAppointment as apiCreateAppointment,
  fetchMyAppointments,
  fetchSlots,
  fetchUpcomingQueue,
  type ApiAppointment,
  type OtpIdentity,
  type OtpPurpose,
  type PaymentInfo,
  type PendingStaff,
  hasAuthToken,
  isBackendConfigured,
  isDemoMode,
  setAuthToken,
} from './api';
import { catalogDoctor, loadCatalog } from './catalog';
import { localUser, tellDemo } from './notifications';
import type { Role } from '../context/AuthContext';
import { normalizePhone, toIsoDate } from '../utils/format';
import {
  DEMO,
  DEMO_OTP,
  DEMO_STAFF,
  delay,
  findDoctor,
  mockSerial,
  mockSlots,
  timeLabel,
  type Department,
  type DemoDoctor,
  type Hospital,
  type Localized,
  type Slot,
} from './mock';

/**
 * Data access for the app. Screens only call these functions.
 * With EXPO_PUBLIC_API_URL set, everything comes from the backend (MongoDB) and failures are thrown.
 * Without a backend (pure demo mode) the mock data in mock.ts and the device storage are used.
 */

/** True when there is no backend at all: the app runs entirely on mock data and device storage. */
const offlineDemo = () => !isBackendConfigured();

/* --------------------------------- Catalog --------------------------------- */

export type { Department, Hospital, Slot };

/** The loaded catalog; throws when it could not be loaded (and demo mode has no mock to fall back to). */
async function readyCatalog() {
  const catalog = await loadCatalog();
  if (catalog.status !== 'ready') throw new ApiError('Could not load hospitals and doctors.', 'network');
  return catalog;
}

export async function getHospitals(): Promise<Hospital[]> {
  return (await readyCatalog()).hospitals;
}

export type DepartmentWithCount = Department & { doctorCount: number };

/** Departments that have doctors, with the doctor count; limited to one hospital when given. */
export async function getDepartments(hospitalId?: string): Promise<DepartmentWithCount[]> {
  const { departments, doctors } = await readyCatalog();
  return departments.map((department) => ({
    ...department,
    doctorCount: doctors.filter(
      (doctor) => doctor.departmentId === department.id && (!hospitalId || doctor.hospitalId === hospitalId),
    ).length,
  })).filter((department) => department.doctorCount > 0);
}

export async function getDoctors(filter: { hospitalId?: string; departmentId?: string } = {}): Promise<DemoDoctor[]> {
  const { doctors } = await readyCatalog();
  return doctors.filter(
    (doctor) =>
      (!filter.hospitalId || doctor.hospitalId === filter.hospitalId) &&
      (!filter.departmentId || doctor.departmentId === filter.departmentId),
  );
}

/** Visiting times on a date. Backend: GET /v1/doctors/{id}/slots (booked times are unavailable). */
export async function getSlots(doctorId: string, date: string): Promise<Slot[]> {
  if (!offlineDemo()) {
    try {
      const slots = await fetchSlots(doctorId, date);
      return slots.map((slot) => ({ time: slot.time, label: timeLabel(slot.time), available: slot.available }));
    } catch (error) {
      if (!isDemoMode()) throw error;
    }
  }
  const doctor = catalogDoctor(doctorId);
  if (!doctor) return [];
  const mine = (await readAppointments())
    .filter((a) => a.doctorId === doctorId && a.date === date && a.status === 'upcoming')
    .map((a) => a.time);
  return mockSlots(doctor, date, mine);
}

/* --------------------------------- Account --------------------------------- */

/** Self-registered staff wait for an admin; patients, seeded and admin-created accounts are approved. */
export type Approval = 'approved' | 'pending' | 'rejected';

export type Profile = {
  role: Role;
  /** Set by the server (or this device in demo mode), never by the user. Missing on older accounts = approved. */
  approval?: Approval;
  name: string;
  /** Canonical 11-digit mobile number, e.g. 01711000001 (also the login id). */
  phone: string;
  /** Optional; also usable as the login id. */
  email: string;
  age: string;
  /** DD/MM/YYYY, optional (age is derived from it when valid). */
  dob: string;
  gender: 'female' | 'male' | 'other' | '';
  district: string;
  area: string;
  /** Patient: home address, where an ambulance is sent ("Home address" in the ambulance booking). */
  address: string;
  /** Map point of the home address, from the phone's location when the patient saved it; null = text only. */
  addressLat: number | null;
  addressLng: number | null;
  bloodGroup: string;
  allergies: string;
  /** Keys of the chronic-condition chips the user ticked. */
  chronic: string[];
  emergencyContact: string;
  /** Doctor */
  bmdc: string;
  departmentId: string;
  hospitalId: string;
  degrees: string;
  fee: string;
  /** Receptionist / hospital admin: hospital name */
  organization: string;
  staffId: string;
  designation: string;
  /** Set by the server: a login the hospital admin created still has its one-time password (must be changed). */
  mustChangePassword?: boolean;
};

export const EMPTY_PROFILE: Profile = {
  role: 'patient', name: '', phone: '', email: '', age: '', dob: '', gender: '', district: '', area: '',
  address: '', addressLat: null, addressLng: null, bloodGroup: '', allergies: '', chronic: [], emergencyContact: '',
  bmdc: '', departmentId: '', hospitalId: '', degrees: '', fee: '',
  organization: '', staffId: '', designation: '',
};

export type AuthErrorCode = 'phone_taken' | 'email_taken';

export class AuthError extends Error {
  constructor(readonly code: AuthErrorCode) {
    super(code);
    this.name = 'AuthError';
  }
}

/**
 * An account kept on this device. Without a backend (demo mode) these are the accounts, with a password hash.
 * With a backend they are only copies of what the server confirmed (`server: true`, no password: the server
 * checks passwords), used to show the profile until the next server answer.
 */
type StoredUser = { phone: string; email: string; passwordHash: string; profile: Profile; server?: boolean };

const USERS_KEY = 'shushastho.users';
const APPOINTMENTS_KEY = 'shushastho.appointments';

/** Password every demo account uses (shown on the login screen). */
export const DEMO_PASSWORD = 'demo123';

/** Fictional accounts so the pitch works without signing up. Keep the same phone numbers in the backend seed. */
export const DEMO_ACCOUNTS: { name: Localized; profile: Profile }[] = [
  { name: DEMO.patient, profile: {
    ...EMPTY_PROFILE, role: 'patient', name: DEMO.patient.en, phone: '01711000001', email: 'ezaz@example.com',
    age: '34', gender: 'male', district: 'Dhaka', area: 'Dhanmondi', bloodGroup: 'B+', emergencyContact: '01811234567',
    // Fictional; same as DEMO_PATIENT_ADDRESS in backend/app/accounts.py.
    address: 'House 12, Road 7, Dhanmondi, Dhaka', addressLat: 23.7443, addressLng: 90.3762 } },
  { name: DEMO_STAFF.doctor, profile: {
    ...EMPTY_PROFILE, role: 'doctor', name: DEMO_STAFF.doctor.en, phone: '01711000002', email: 'karim@example.com',
    age: '41', gender: 'female', district: 'Dhaka', area: 'Dhanmondi', bmdc: 'A-48213', departmentId: 'medicine',
    hospitalId: 'dhaka-medicare', degrees: 'MBBS, FCPS (Medicine)', fee: String(DEMO.fee) } },
  { name: DEMO_STAFF.receptionist, profile: {
    ...EMPTY_PROFILE, role: 'receptionist', name: DEMO_STAFF.receptionist.en, phone: '01711000003',
    age: '29', gender: 'female', district: 'Dhaka', area: 'Dhanmondi',
    organization: DEMO.hospital.en, hospitalId: 'dhaka-medicare', staffId: 'DMH-R-014' } },
  { name: DEMO_STAFF.hospitalAdmin, profile: {
    ...EMPTY_PROFILE, role: 'hospitalAdmin', name: DEMO_STAFF.hospitalAdmin.en, phone: '01711000005',
    age: '45', gender: 'male', district: 'Dhaka', area: 'Dhanmondi',
    organization: DEMO.hospital.en, hospitalId: 'dhaka-medicare', designation: 'Hospital Manager' } },
  { name: DEMO_STAFF.superAdmin, profile: {
    ...EMPTY_PROFILE, role: 'superAdmin', name: DEMO_STAFF.superAdmin.en, phone: '01711000006', email: 'nusrat@example.com',
    age: '39', gender: 'female', district: 'Dhaka', area: 'Gulshan',
    organization: 'ShuShastho Platform', designation: 'Platform Administrator' } },
];

/** Demo only: a real backend hashes passwords on the server (see backend/app/auth.py). */
function hashPassword(phone: string, password: string): string {
  let a = 5381;
  let b = 52711;
  const text = `${phone}:${password}`;
  for (let i = 0; i < text.length; i += 1) {
    a = ((a << 5) + a + text.charCodeAt(i)) >>> 0;
    b = ((b * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return `${a.toString(16)}${b.toString(16)}`;
}

function userFromProfile(profile: Profile, password: string): StoredUser {
  return { phone: profile.phone, email: profile.email.trim().toLowerCase(), passwordHash: hashPassword(profile.phone, password), profile };
}

/** All users on this device; the demo accounts are added the first time. */
async function readUsers(): Promise<StoredUser[]> {
  let users: StoredUser[] = [];
  try {
    const raw = await AsyncStorage.getItem(USERS_KEY);
    if (raw) {
      users = (JSON.parse(raw) as StoredUser[]).map((u) => {
        const profile: Profile = { ...EMPTY_PROFILE, ...u.profile };
        // Demo accounts saved before they had a hospital id (needed to scope staff approvals).
        const demo = DEMO_ACCOUNTS.find((d) => d.profile.phone === u.phone)?.profile;
        if (demo && !profile.hospitalId) profile.hospitalId = demo.hospitalId;
        // ...and before patients had a home address (the ambulance demo picks it up).
        if (demo && !profile.address && demo.address) {
          Object.assign(profile, { address: demo.address, addressLat: demo.addressLat, addressLng: demo.addressLng });
        }
        return { ...u, profile };
      });
    }
  } catch {
    users = [];
  }
  if (!offlineDemo()) {
    // With a backend the device keeps only copies of accounts the server confirmed. Accounts an older version made
    // on the device (the demo logins, offline sign-ups) and their password hashes are dropped: the demo logins are
    // real server accounts (backend/scripts/seed_demo_users.py).
    const confirmed = users.filter((u) => u.server);
    if (confirmed.length !== users.length || confirmed.some((u) => u.passwordHash)) {
      users = confirmed.map((u) => ({ ...u, passwordHash: '' }));
      await writeUsers(users);
    }
    return users;
  }
  // Demo mode without a backend (isDemoMode() is true): the device needs the demo accounts to log in.
  const missing = DEMO_ACCOUNTS.filter((demo) => !users.some((u) => u.phone === demo.profile.phone));
  if (missing.length > 0) {
    users = [...users, ...missing.map((demo) => userFromProfile(demo.profile, DEMO_PASSWORD))];
    await writeUsers(users);
  }
  return users;
}

async function writeUsers(users: StoredUser[]): Promise<void> {
  await AsyncStorage.setItem(USERS_KEY, JSON.stringify(users));
}

function matches(user: StoredUser, identifier: string): boolean {
  if (identifier.includes('@')) return user.email !== '' && user.email === identifier.trim().toLowerCase();
  const phone = normalizePhone(identifier);
  return phone !== null && user.phone === phone;
}

/**
 * Name to show in headers. The seeded (fictional) demo accounts have a Bangla spelling too; it is only a
 * translation of the name the server has, so it is used only while that name is unchanged.
 */
export function displayName(profile: Pick<Profile, 'name' | 'phone'>): Localized {
  const demo = DEMO_ACCOUNTS.find((d) => d.profile.phone === profile.phone && d.name.en === profile.name.trim());
  return demo?.name ?? { en: profile.name, bn: profile.name };
}

/** True when this phone or email already belongs to an account. */
export async function isTaken(phone: string, email: string): Promise<AuthErrorCode | null> {
  const users = await readUsers();
  if (users.some((u) => u.phone === phone)) return 'phone_taken';
  if (email.trim() !== '' && users.some((u) => u.email === email.trim().toLowerCase())) return 'email_taken';
  return null;
}

/* ---- Backend wiring ----
 * With EXPO_PUBLIC_API_URL set, each call below goes to the backend only (POST /v1/auth/..., /v1/users/me).
 * Only a 2xx answer counts as success. A definite refusal (wrong password, phone already used ...) is returned
 * as such; any other failure (network, timeout, 5xx) is thrown as an ApiError so the screen can show it.
 * There is no fallback to device accounts then. Accounts the server knows are copied to the device (cache).
 * Without EXPO_PUBLIC_API_URL (pure demo mode) the accounts saved on this device are used.
 */

const TOKEN_KEY = 'shushastho.token';

async function rememberToken(token: string | null): Promise<void> {
  setAuthToken(token);
  try {
    if (token) await AsyncStorage.setItem(TOKEN_KEY, token);
    else await AsyncStorage.removeItem(TOKEN_KEY);
  } catch {
    // The token only lives in memory then; the next login gets a new one.
  }
}

/** App start: reuse the saved session token (stay logged in). */
export async function restoreAuthToken(): Promise<void> {
  try {
    const token = await AsyncStorage.getItem(TOKEN_KEY);
    if (token) setAuthToken(token);
  } catch {
    // No token: profile calls stay local.
  }
}

/** Log out / demo role switch: stop sending the user's token. */
export function clearAuthToken(): void {
  rememberToken(null).catch(() => undefined);
}

function definite(error: unknown, ...codes: string[]): boolean {
  return error instanceof ApiError && error.code !== undefined && codes.includes(error.code);
}

/** Keep a copy of an account the server confirmed (its profile only: no password is kept on the device). */
async function saveLocal(profile: Profile): Promise<void> {
  const full: Profile = { ...EMPTY_PROFILE, ...profile };
  const users = (await readUsers()).filter((u) => u.phone !== full.phone);
  await writeUsers([...users, { phone: full.phone, email: full.email.trim().toLowerCase(), passwordHash: '', profile: full, server: true }]);
}

/** Demo mode without a backend only: the device's own accounts have a password. */
async function setLocalPassword(phone: string, password: string): Promise<void> {
  if (!offlineDemo()) return;
  const users = await readUsers();
  await writeUsers(users.map((u) => (u.phone === phone ? { ...u, passwordHash: hashPassword(phone, password) } : u)));
}

/* ---- SMS codes (sign-up, forgot password) ----
 * Backend: POST /v1/auth/otp/send sends a real SMS; /otp/verify returns a single-use verification token that
 * register() / resetPassword() hand to the server. Pure demo mode (no backend): no SMS, the code is 123456.
 */

export type { OtpIdentity, OtpPurpose };
/** `code` is set while SMS is paused: the app shows it on screen. */
export type CodeSent = { to: string; resendIn: number; code?: string };

const DEMO_TOKEN = 'demo:';

function maskPhone(phone: string): string {
  return phone.slice(0, 3) + '*'.repeat(Math.max(phone.length - 5, 0)) + phone.slice(-2);
}

/**
 * Sign-up: the new phone number. Reset: the account's phone or email, plus the account's name and birth date / age.
 * Null when there is no such account. Throws AuthError('phone_taken') or ApiError (e.g. identity_mismatch).
 */
export async function sendCode(purpose: OtpPurpose, identifier: string, identity?: OtpIdentity): Promise<CodeSent | null> {
  if (isBackendConfigured()) {
    try {
      const sent = await apiSendOtp(purpose, identifier, identity);
      return { to: sent.to, resendIn: sent.resendIn, code: sent.delivery === 'screen' ? sent.code : undefined };
    } catch (error) {
      if (definite(error, 'not_found')) return null;
      if (definite(error, 'phone_taken')) throw new AuthError('phone_taken');
      throw error;
    }
  }
  const users = await readUsers();
  if (purpose === 'signup') {
    const phone = normalizePhone(identifier) ?? identifier;
    if (users.some((u) => u.phone === phone)) throw new AuthError('phone_taken');
    return { to: maskPhone(phone), resendIn: 60, code: DEMO_OTP };
  }
  const user = users.find((u) => matches(u, identifier));
  if (!user) return null;
  // Same check as the server: the name as saved (case / spacing ignored).
  const norm = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!identity || norm(identity.name) !== norm(user.profile.name)) {
    throw new ApiError('These details do not match the account.', 'http', 400, 'identity_mismatch');
  }
  return { to: maskPhone(user.phone), resendIn: 60, code: DEMO_OTP };
}

/** Check the code; resolves to the verification token. A wrong / expired code rejects with an ApiError (code otp_*). */
export async function verifyCode(purpose: OtpPurpose, identifier: string, code: string): Promise<string> {
  if (isBackendConfigured()) return apiVerifyOtp(purpose, identifier, code);
  if (code !== DEMO_OTP) throw new ApiError('The code is not correct.', 'http', 400, 'otp_wrong');
  const phone = purpose === 'signup'
    ? normalizePhone(identifier) ?? identifier
    : (await readUsers()).find((u) => matches(u, identifier))?.phone ?? '';
  return `${DEMO_TOKEN}${purpose}:${phone}`;
}

/** Create an account with the token from verifyCode('signup'). Throws AuthError when the phone or email is used. */
export async function register(profile: Profile, password: string, verificationToken: string): Promise<Profile> {
  if (isBackendConfigured()) {
    let session;
    try {
      session = await apiRegister(profile, password, verificationToken);
    } catch (error) {
      if (definite(error, 'phone_taken', 'email_taken')) {
        throw new AuthError((error as ApiError).code === 'email_taken' ? 'email_taken' : 'phone_taken');
      }
      throw error;
    }
    await saveLocal(session.profile);
    await rememberToken(session.token);
    return { ...EMPTY_PROFILE, ...session.profile };
  }
  if (verificationToken !== `${DEMO_TOKEN}signup:${profile.phone}`) {
    throw new ApiError('Please verify this phone number first.', 'http', 400, 'otp_token_invalid');
  }
  const taken = await isTaken(profile.phone, profile.email);
  if (taken) throw new AuthError(taken);
  // Decided here, never taken from the form: staff wait for an admin.
  const created: Profile = { ...profile, approval: profile.role === 'patient' ? 'approved' : 'pending' };
  const users = await readUsers();
  await writeUsers([...users, userFromProfile(created, password)]);
  await rememberToken(null);
  return created;
}

/** Log in with phone or email + password. Resolves to the profile, or null when the details are wrong. */
export async function login(identifier: string, password: string): Promise<Profile | null> {
  if (isBackendConfigured()) {
    let session;
    try {
      session = await apiLogin(identifier, password);
    } catch (error) {
      if (definite(error, 'invalid_credentials')) return null;
      throw error;
    }
    await saveLocal(session.profile);
    await rememberToken(session.token);
    return { ...EMPTY_PROFILE, ...session.profile };
  }
  const users = await readUsers();
  const user = users.find((u) => matches(u, identifier));
  if (!user || user.passwordHash !== hashPassword(user.phone, password)) return null;
  await rememberToken(null);
  return user.profile;
}

/**
 * Forgot password, last step: set a new password with the token from verifyCode('reset'). False when the account
 * is gone; an expired token rejects with an ApiError (otp_token_invalid).
 */
export async function resetPassword(identifier: string, verificationToken: string, newPassword: string): Promise<boolean> {
  const users = await readUsers();
  const local = users.find((u) => matches(u, identifier));
  if (isBackendConfigured()) {
    try {
      await apiResetPassword(verificationToken, newPassword);
    } catch (error) {
      if (definite(error, 'not_found')) return false;
      throw error;
    }
    if (local) await setLocalPassword(local.phone, newPassword);
    return true;
  }
  if (!local || verificationToken !== `${DEMO_TOKEN}reset:${local.phone}`) return false;
  await setLocalPassword(local.phone, newPassword);
  return true;
}

/** Signed-in user changes their own password. False when the current password is wrong. */
export async function changePassword(phone: string, current: string, next: string): Promise<boolean> {
  if (isBackendConfigured() && hasAuthToken()) {
    try {
      await apiChangePassword(current, next);
    } catch (error) {
      if (definite(error, 'wrong_password')) return false;
      throw error;
    }
    await setLocalPassword(phone, next);
    return true;
  }
  const users = await readUsers();
  const user = users.find((u) => u.phone === phone);
  if (!user || user.passwordHash !== hashPassword(phone, current)) return false;
  await setLocalPassword(phone, next);
  return true;
}

export async function getMe(phone: string): Promise<Profile | null> {
  return (await readUsers()).find((u) => u.phone === phone)?.profile ?? null;
}

/**
 * Save profile changes. The role and phone number cannot be changed here.
 * Signed in to the backend: saved on the server first (throws ApiError on failure), then on the device.
 */
export async function updateMe(phone: string, patch: Partial<Profile>): Promise<Profile | null> {
  const users = await readUsers();
  const user = users.find((u) => u.phone === phone);
  if (!user) return null;
  let profile: Profile = { ...user.profile, ...patch, role: user.profile.role, phone: user.profile.phone, approval: user.profile.approval };
  // Same rule as the server: staff who move to another hospital / pharmacy need a fresh approval.
  const staff = profile.role !== 'patient' && profile.role !== 'superAdmin';
  if (staff && (profile.hospitalId !== user.profile.hospitalId || profile.organization !== user.profile.organization)) {
    profile.approval = 'pending';
  }
  if (isBackendConfigured() && hasAuthToken()) {
    const { role: _role, phone: _phone, approval: _approval, ...editable } = profile;
    const saved = await apiUpdateMe(editable);
    profile = { ...profile, ...saved, role: user.profile.role, phone: user.profile.phone };
  }
  await writeUsers(users.map((u) => (u === user ? { ...u, email: profile.email.trim().toLowerCase(), profile } : u)));
  return profile;
}

/**
 * Re-read the signed-in account (a pending staff member checking whether an admin has approved them).
 * Backend: GET /v1/users/me, then the device copy is updated. Demo mode: the device copy.
 */
export async function refreshMe(phone: string): Promise<Profile | null> {
  if (isBackendConfigured() && hasAuthToken()) {
    const saved = { ...EMPTY_PROFILE, ...(await apiGetMe()) };
    const users = await readUsers();
    await writeUsers(users.map((u) => (u.phone === saved.phone ? { ...u, profile: saved } : u)));
    return saved;
  }
  return getMe(phone);
}

/* ------------------------------ Staff approvals ------------------------------ */

export type { PendingStaff };

const STAFF_SIGNUP: readonly Role[] = ['doctor', 'receptionist', 'hospitalAdmin'];

function toPending(profile: Profile): PendingStaff {
  return {
    phone: profile.phone, role: profile.role as PendingStaff['role'], name: profile.name,
    approval: profile.approval ?? 'approved', bmdc: profile.bmdc, departmentId: profile.departmentId,
    staffId: profile.staffId, designation: profile.designation, organization: profile.organization,
    hospitalId: profile.hospitalId, hospitalName: { en: profile.organization, bn: profile.organization }, requestedAt: '',
  };
}

/** Demo mode scope: the super admin decides everyone; a hospital admin their hospital's doctors and front desk. */
function inScope(admin: Profile | null, staff: Profile): boolean {
  if (!STAFF_SIGNUP.includes(staff.role)) return false;
  if (!admin || admin.role === 'superAdmin') return true;
  return admin.role === 'hospitalAdmin' && (staff.role === 'doctor' || staff.role === 'receptionist')
    && staff.hospitalId !== '' && staff.hospitalId === admin.hospitalId;
}

/** Staff accounts waiting for this admin's decision. Backend: GET /v1/admin/staff/pending. */
export async function listPendingStaff(admin: Profile | null): Promise<PendingStaff[]> {
  if (isBackendConfigured()) return apiPendingStaff();
  return (await readUsers())
    .filter((u) => u.profile.approval === 'pending' && inScope(admin, u.profile))
    .map((u) => toPending(u.profile));
}

/** Approve or reject a pending staff account. Backend: POST /v1/admin/staff/{phone}/decision. */
export async function decideStaff(admin: Profile | null, phone: string, approve: boolean): Promise<void> {
  if (isBackendConfigured()) {
    await apiDecideStaff(phone, approve);
    return;
  }
  const users = await readUsers();
  const target = users.find((u) => u.phone === phone);
  if (!target || target.profile.approval !== 'pending' || !inScope(admin, target.profile)) return;
  const approval: Approval = approve ? 'approved' : 'rejected';
  await writeUsers(users.map((u) => (u === target ? { ...u, profile: { ...u.profile, approval } } : u)));
}

/* ------------------------------- Appointments ------------------------------- */

export type PatientInfo = {
  forSelf: boolean;
  name: string;
  age: string;
  gender: Profile['gender'];
  relation: string;
  phone: string;
};

export type { PaymentInfo, PaymentMethod, PaymentStatus } from './api';

export type Appointment = {
  id: string;
  doctorId: string;
  hospitalId: string;
  departmentId: string;
  chamberId: string;
  /** YYYY-MM-DD */
  date: string;
  /** 24h "HH:mm" */
  time: string;
  serial: number;
  fee: number;
  patient: PatientInfo;
  reason: string;
  /** Missing on appointments saved before payments existed (treated as pay at chamber). */
  payment?: PaymentInfo;
  /** 'completed' once the doctor has finished the visit. */
  status: 'upcoming' | 'cancelled' | 'completed';
  /** Backend only: the front desk has checked this patient in. */
  checkedIn?: boolean;
  /** Replaced by a newer booking of the same demo slot; never shown. */
  hidden?: boolean;
  /** Demo mode only: the account on this device that booked it. */
  bookedBy?: string;
  createdAt: string;
};

export type CreateAppointmentInput = {
  doctorId: string;
  date: string;
  time: string;
  patient: PatientInfo;
  reason: string;
  payment: PaymentInfo;
  idempotencyKey: string;
};

const appointmentListeners = new Set<() => void>();

/** Lets screens (Serials, Home, the live queue) reload after a booking or a cancellation. */
export function subscribeAppointments(listener: () => void) {
  appointmentListeners.add(listener);
  return () => { appointmentListeners.delete(listener); };
}

function notifyAppointments() {
  appointmentListeners.forEach((listener) => listener());
}

/** Demo mode: the approved accounts on this device, to work out whose bell a local booking belongs to. */
export async function demoProfiles(): Promise<Profile[]> {
  return (await readUsers()).map((u) => u.profile).filter((p) => (p.approval ?? 'approved') === 'approved');
}

/** Demo mode: the bell of the patient, the doctor and the hospital's staff (the server does this otherwise). */
async function tellAppointment(appointment: Appointment, type: 'booked' | 'cancelled') {
  const doctor = findDoctor(appointment.doctorId);
  const owner = appointment.bookedBy ?? DEMO_ACCOUNTS[0].profile.phone;
  tellDemo(await demoProfiles(), {
    patient: type === 'booked' ? 'booking_confirmed' : 'booking_cancelled',
    staff: type === 'booked' ? 'staff_booking_new' : 'staff_booking_cancelled',
    patientPhone: owner,
    hospitalId: appointment.hospitalId,
    // Only the demo doctor's listing has an account.
    doctorPhone: doctor.id === DEMO.doctorId ? DEMO_ACCOUNTS.find((a) => a.profile.role === 'doctor')?.profile.phone : undefined,
    patientName: { en: appointment.patient.name, bn: appointment.patient.name === DEMO.patient.en ? DEMO.patient.bn : appointment.patient.name },
    note: {
      ...(type === 'cancelled' ? { by: localUser() === owner ? 'patient' as const : 'hospital' as const } : {}),
      appointmentId: appointment.id, doctorId: doctor.id, doctorName: doctor.name, date: appointment.date, time: appointment.time, serial: appointment.serial,
    },
  });
}

/* Device storage: only used without a backend (pure demo mode). */
async function readAppointments(): Promise<Appointment[]> {
  try {
    const raw = await AsyncStorage.getItem(APPOINTMENTS_KEY);
    return raw ? (JSON.parse(raw) as Appointment[]) : [];
  } catch {
    return [];
  }
}

function fromApi(appointment: ApiAppointment): Appointment {
  return { ...appointment, patient: { ...appointment.patient } };
}

/**
 * Book a slot.
 * Backend: POST /v1/appointments with the patient, time and reason. Only the server's answer counts: any failure
 * is thrown (ApiError) and nothing is saved, so the screen shows an error and can retry with the same key.
 * No backend (pure demo mode): the serial comes from the mock data and the booking is kept on the device.
 */
export async function createAppointment(input: CreateAppointmentInput): Promise<Appointment> {
  if (!offlineDemo()) {
    await loadCatalog();
    const doctor = catalogDoctor(input.doctorId);
    if (!doctor) throw new ApiError('Doctor not found', 'http', 404, 'doctor_not_found');
    const result = await apiCreateAppointment({
      doctorId: doctor.id,
      chamberId: doctor.chambers[0]?.chamberId ?? '',
      date: input.date,
      time: input.time,
      patient: input.patient,
      reason: input.reason,
      paymentMethod: input.payment.method,
      paymentStatus: input.payment.status,
      transactionId: input.payment.transactionId,
      amount: input.payment.amount,
      idempotencyKey: input.idempotencyKey,
    });
    notifyAppointments();
    return fromApi(result.appointment);
  }

  const doctor = findDoctor(input.doctorId);
  const chamber = doctor.chambers[0];
  await delay(700);
  const serial = mockSerial(doctor, input.date, input.time);

  const existing = await readAppointments();
  const duplicate = existing.find((a) => a.id === `apt-${input.idempotencyKey}`);
  if (duplicate) return duplicate;

  const appointment: Appointment = {
    id: `apt-${input.idempotencyKey}`,
    doctorId: doctor.id,
    hospitalId: doctor.hospitalId,
    departmentId: doctor.departmentId,
    chamberId: chamber.chamberId,
    date: input.date,
    time: input.time,
    serial,
    fee: doctor.fee,
    patient: input.patient,
    reason: input.reason,
    payment: input.payment,
    status: 'upcoming',
    bookedBy: localUser(),
    createdAt: new Date().toISOString(),
  };
  // A new booking of the demo slot (#17) replaces the demo appointment.
  const supersedes = doctor.id === DEMO.doctorId && serial === DEMO.serial
    && !existing.some((a) => a.id === DEMO_APPOINTMENT_ID);
  const stubs = supersedes ? [{ ...demoAppointment(), status: 'cancelled' as const, hidden: true }] : [];
  await AsyncStorage.setItem(APPOINTMENTS_KEY, JSON.stringify([appointment, ...stubs, ...existing]));
  await tellAppointment(appointment, 'booked');
  notifyAppointments();
  return appointment;
}

const DEMO_APPOINTMENT_ID = 'apt-demo-17';

/**
 * Pure demo mode only (no backend): the demo story's booking (Ezaz · Dr. Karim · #17, today).
 * It is only stored once the user cancels it or books a new #17 over it.
 */
function demoAppointment(): Appointment {
  const doctor = findDoctor(DEMO.doctorId);
  return {
    id: DEMO_APPOINTMENT_ID,
    doctorId: doctor.id,
    hospitalId: doctor.hospitalId,
    departmentId: doctor.departmentId,
    chamberId: doctor.chambers[0].chamberId,
    date: toIsoDate(new Date()),
    time: DEMO.visitTime24,
    serial: DEMO.serial,
    fee: doctor.fee,
    patient: { forSelf: true, name: DEMO.patient.en, age: '34', gender: 'male', relation: '', phone: '01711234567' },
    reason: '',
    payment: { method: 'cash_at_chamber', status: 'pay_at_chamber', amount: doctor.fee },
    status: 'upcoming',
    createdAt: new Date().toISOString(),
  };
}

async function localAppointments(): Promise<Appointment[]> {
  const stored = await readAppointments();
  const visible = stored.filter((a) => !a.hidden);
  return stored.some((a) => a.id === DEMO_APPOINTMENT_ID) ? visible : [demoAppointment(), ...visible];
}

/**
 * The signed-in patient's appointments.
 * Backend: GET /v1/appointments/mine (only this user's bookings; nothing added). Throws on failure, unless
 * EXPO_PUBLIC_DEMO_MODE="true". No backend: the device list plus the demo booking.
 */
export async function getMyAppointments(): Promise<Appointment[]> {
  if (offlineDemo()) return localAppointments();
  try {
    return (await fetchMyAppointments()).map(fromApi);
  } catch (error) {
    if (isDemoMode()) return localAppointments();
    throw error;
  }
}

/** A booking on the doctor's dashboard: today's waiting patients and the later days. */
export type DoctorBooking = {
  /** Missing only in demo mode's built-in waiting room (then it cannot be cancelled). */
  appointmentId?: string;
  serial: number;
  name: Localized;
  phone: string;
  age: number;
  summary: Localized;
  /** YYYY-MM-DD */
  date: string;
  time?: string | null;
};

/** The doctor's bookings after today, soonest first. Demo mode: the ones made on this device. */
export async function getUpcomingBookings(doctorId: string): Promise<DoctorBooking[]> {
  if (!offlineDemo()) {
    return (await fetchUpcomingQueue(doctorId)).map((i) => ({
      appointmentId: i.appointmentId, serial: i.serialNumber, name: i.patientName, phone: i.phone, age: i.age,
      summary: i.summary, date: i.date, time: i.time,
    }));
  }
  const today = toIsoDate(new Date());
  return (await readAppointments())
    .filter((a) => a.doctorId === doctorId && a.status === 'upcoming' && !a.hidden && a.date > today)
    .sort((a, b) => a.date.localeCompare(b.date) || a.serial - b.serial)
    .map((a) => ({
      appointmentId: a.id, serial: a.serial, name: { en: a.patient.name, bn: a.patient.name }, phone: a.patient.phone,
      age: Number(a.patient.age) || 0, summary: { en: a.reason, bn: a.reason }, date: a.date, time: a.time,
    }));
}

/** Cancel a future appointment. Backend: POST /v1/appointments/{id}/cancel (throws on failure). */
export async function cancelAppointment(id: string): Promise<void> {
  if (!offlineDemo()) {
    await cancelAppointmentApi(id);
    notifyAppointments();
    return;
  }
  const stored = await readAppointments();
  const found = stored.find((a) => a.id === id);
  const next = found
    ? stored.map((a) => (a.id === id ? { ...a, status: 'cancelled' as const } : a))
    : id === DEMO_APPOINTMENT_ID
      ? [{ ...demoAppointment(), status: 'cancelled' as const }, ...stored]
      : stored;
  await AsyncStorage.setItem(APPOINTMENTS_KEY, JSON.stringify(next));
  const cancelled = next.find((a) => a.id === id);
  if (cancelled && found?.status !== 'cancelled') await tellAppointment(cancelled, 'cancelled');
  notifyAppointments();
}

export function appointmentTimeLabel(appointment: Pick<Appointment, 'time'>): Localized {
  return timeLabel(appointment.time);
}
