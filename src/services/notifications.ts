import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiRequest, isBackendConfigured, isRecord, type ApiAmbulanceType, type ApiBedType, type UrgentReason } from './api';
import type { Profile } from './data';
import type { Localized } from './mock';

/**
 * The bell: booking, serial and cancellation updates of the signed-in user.
 * - Backend configured: GET /v1/notifications returns only the rows of the account behind the session token
 *   (backend/app/notify.py decides who is told what).
 * - No backend (pure demo): a list on the device, one entry per account, read by the signed-in account's phone.
 */
export type PatientNote =
  | 'booking_confirmed' | 'booking_cancelled' | 'serial_called' | 'serial_next' | 'serial_no_show' | 'serial_restored'
  | 'serial_urgent' | 'queue_delay' | 'ambulance_booked' | 'ambulance_sent' | 'ambulance_cancelled' | 'bed_held' | 'bed_cancelled';
export type StaffNote =
  | 'staff_booking_new' | 'staff_booking_cancelled' | 'staff_serial_urgent' | 'staff_serial_no_show' | 'staff_serial_restored'
  | 'staff_ambulance_new' | 'staff_ambulance_cancelled' | 'staff_bed_new' | 'staff_bed_cancelled';

export type AppNotification = {
  id: string;
  type: PatientNote | StaffNote;
  read: boolean;
  createdAt: string;
  /** Who cancelled. */
  by?: 'patient' | 'hospital';
  /** Staff only; never sent to the super admin. */
  patientName?: Localized;
  appointmentId?: string;
  doctorId?: string;
  doctorName?: Localized;
  /** YYYY-MM-DD, and 24h "HH:mm" (walk-ins have no time). */
  date?: string;
  time?: string;
  serial?: number;
  walkIn?: boolean;
  reason?: UrgentReason;
  delayMinutes?: number;
  estimatedMinutes?: number;
  reference?: string;
  ambulanceType?: ApiAmbulanceType;
  bedType?: ApiBedType;
  /** Ambulance service or hospital. */
  placeName?: Localized;
  plate?: string;
};

export type NotificationList = { unread: number; items: AppNotification[] };

const isNotificationList = (v: unknown): v is NotificationList =>
  isRecord(v) && typeof v.unread === 'number' && Array.isArray(v.items)
  && v.items.every((n) => isRecord(n) && typeof n.id === 'string' && typeof n.type === 'string');

/** The signed-in user's notifications, newest first. */
export async function fetchMyNotifications(phone: string): Promise<NotificationList> {
  if (isBackendConfigured()) return apiRequest('/v1/notifications', { method: 'GET' }, isNotificationList);
  const items = (await readLocal()).filter((n) => n.userId === phone).slice(0, 50);
  return { unread: items.filter((n) => !n.read).length, items };
}

export async function markAllNotificationsRead(phone: string): Promise<void> {
  if (isBackendConfigured()) {
    await apiRequest('/v1/notifications/read-all', { method: 'POST' }, isRecord);
    return;
  }
  await changeLocal((list) => list.map((n) => (n.userId === phone ? { ...n, read: true } : n)));
}

/* -------------------------- demo mode (no backend) -------------------------- */

type LocalNote = AppNotification & { userId: string };

const LOCAL_KEY = 'shushastho.notifications';
const LOCAL_LIMIT = 200;
const listeners = new Set<() => void>();
let writes: Promise<void> = Promise.resolve();
let user = '';

/** The signed-in account (set by AuthContext): the patient of a booking made on this device. */
export function setLocalUser(phone: string | undefined) {
  user = phone ?? '';
}

export function localUser(): string {
  return user;
}

/** Demo mode: called when something was added on this device. */
export function subscribeLocalNotifications(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

async function readLocal(): Promise<LocalNote[]> {
  try {
    const raw = await AsyncStorage.getItem(LOCAL_KEY);
    return raw ? (JSON.parse(raw) as LocalNote[]) : [];
  } catch {
    return [];
  }
}

/** One change at a time, so two quick updates cannot overwrite each other. */
function changeLocal(change: (list: LocalNote[]) => LocalNote[]): Promise<void> {
  writes = writes
    .then(async () => AsyncStorage.setItem(LOCAL_KEY, JSON.stringify(change(await readLocal()).slice(0, LOCAL_LIMIT))))
    .catch(() => undefined);
  return writes;
}

type NoteFields = Omit<AppNotification, 'id' | 'type' | 'read' | 'createdAt'>;

/** `once`: an event told only once per user (e.g. "it is your turn"). */
export async function addLocal(phones: string[], type: AppNotification['type'], fields: NoteFields, once?: string): Promise<void> {
  if (isBackendConfigured() || phones.length === 0) return;
  const now = new Date();
  await changeLocal((list) => {
    const added = [...new Set(phones)].map((phone, i): LocalNote => ({
      ...fields, type, userId: phone, read: false, createdAt: now.toISOString(),
      id: once ? `${type}|${once}|${phone}` : `local-${now.getTime()}-${Math.random().toString(36).slice(2)}-${i}`,
    }));
    return [...added.filter((n) => !list.some((old) => old.id === n.id)), ...list];
  });
  listeners.forEach((listener) => listener());
}

export type DemoUpdate = {
  patient?: PatientNote;
  staff?: StaffNote;
  /** Default: the signed-in account. */
  patientPhone?: string;
  doctorPhone?: string;
  hospitalId?: string;
  patientName?: Localized;
  note: NoteFields;
};

/** Same rules as the server: the patient, their doctor, the hospital's desk, and the super admin without the name. */
export async function tellDemo(profiles: Profile[], update: DemoUpdate): Promise<void> {
  const { patient, staff, hospitalId, patientName, note } = update;
  const owner = update.patientPhone ?? user;
  if (patient && owner) await addLocal([owner], patient, note);
  if (!staff) return;
  const phones = (match: (p: Profile) => boolean) => profiles.filter((p) => match(p) && p.phone !== user).map((p) => p.phone);
  const involved = phones((p) => (p.role === 'doctor' && p.phone === update.doctorPhone)
    || ((p.role === 'receptionist' || p.role === 'hospitalAdmin') && !!hospitalId && p.hospitalId === hospitalId));
  await addLocal(involved, staff, { ...note, patientName });
  await addLocal(phones((p) => p.role === 'superAdmin'), staff, note);
}
