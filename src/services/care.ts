import {
  ApiError,
  apiRequest,
  isBackendConfigured,
  isRecord,
  type ApiDoctor,
  type QueueResponse,
  type UrgentReason,
} from './api';
import {
  DEMO,
  demoReports,
  HOSPITALS,
  MEDICINES,
  pharmacies as demoPharmacies,
  PLATFORM,
  prescription as demoPrescription,
  TESTS,
  type DemoReportRow,
  type Localized,
  type RxItemInput,
} from './mock';
import { scheduleText, type Dose } from '../utils/dose';
import { addDays, toIsoDate } from '../utils/format';

/**
 * Clinical records after the booking: prescriptions, pharmacy orders, recovery check-ins, lab reports, walk-ins,
 * the doctor's schedule and the super admin overview.
 * - Backend configured: everything is read from and saved to the server (MongoDB). Errors are thrown as
 *   ApiError; nothing is faked.
 * - No backend (pure demo): a small in-memory store with the demo story, shared by every role on this device
 *   so the hidden role switcher still shows the whole flow.
 * Any change calls the `subscribeCare` listeners, so open screens reload.
 */

/**
 * A medicine on a prescription (or in the medicine list). `dose` is the doctor's morning/noon/night count and
 * before/after food (null when it does not fit, e.g. ORS "6 times a day": then `note`/`schedule` say how).
 * Older prescriptions have no `dose`/`note`: show `schedule`.
 */
export type Medicine = { id: string; name: Localized; schedule: Localized; days: number; dose?: Dose | null; note?: Localized | null };

export type { RxItemInput };

export type Prescription = {
  id: string;
  appointmentId: string;
  doctorId: string;
  hospitalId: string;
  /** Day of the visit (YYYY-MM-DD). */
  date: string;
  diagnosis: Localized;
  medicines: Medicine[];
  tests: string[];
  followUpDate: string | null;
  /** Longest medicine course in days (0 = none): the recovery check-in runs for this long. */
  courseDays: number;
  patientName: Localized;
  createdAt: string;
};

export type PharmacyOption = {
  id: string;
  name: Localized;
  detail: Localized;
  /** Price of the medicines this pharmacy has in stock (from its own stock list). */
  price: number;
  inStock: number;
  total: number;
  /** Medicine ids it does not have. */
  missing: string[];
};

export type OrderStatus = 'requested' | 'accepted' | 'partial' | 'rejected' | 'ready';

export type PharmacyOrder = {
  id: string;
  prescriptionId: string;
  pharmacyId: string;
  pharmacyName: Localized;
  patientName: Localized;
  phone: string;
  medicines: Medicine[];
  price: number;
  status: OrderStatus;
  /** Medicines the pharmacy cannot supply. */
  unavailableMedicineIds: string[];
  createdAt: string;
  updatedAt: string;
};

export type Mood = 'better' | 'same' | 'worse';
export type CheckInSymptom = 'belly' | 'bleeding' | 'vomiting' | 'weakness';

export type CheckIn = {
  id: string;
  prescriptionId: string | null;
  date: string;
  /** Day of the medicine course (1 = the visit day), when linked to a prescription. */
  day: number | null;
  mood: Mood;
  tempF: number;
  symptoms: CheckInSymptom[];
  tookMeds: boolean;
  redFlag: boolean;
  createdAt: string;
};

export type ReportRow = DemoReportRow;

export type LabReport = {
  id: string;
  lab: string;
  title: Localized;
  date: string;
  rows: ReportRow[];
  /** Plain-language summary, when there is one. */
  summary: Localized | null;
  viewed: boolean;
  sharedWithDoctorId: string | null;
};

export type Records = { prescriptions: Prescription[]; orders: PharmacyOrder[]; checkins: CheckIn[]; reports: LabReport[] };

export type PharmacyInbox = { pharmacy: { id: string; name: Localized } | null; orders: PharmacyOrder[] };

export type AdminHospital = { id: string; name: Localized; approved: boolean; doctors: number; patientsToday: number };
export type AdminOverview = {
  totals: { hospitals: number; doctors: number; patients: number; aiChatsToday: number };
  hospitals: AdminHospital[];
};

/* --------------------------------- listeners --------------------------------- */

const listeners = new Set<() => void>();

/** Called after any change (a new prescription, order, answer, check-in, report update). */
export function subscribeCare(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function changed<T>(value: T): T {
  listeners.forEach((listener) => listener());
  return value;
}

/* ------------------------------ demo (no backend) ------------------------------ */

const DEMO_APPOINTMENT = `demo-${DEMO.serial}`;
const now = () => new Date().toISOString();
const uid = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 10)}`;

const asLocalized = (text: string | Localized): Localized => (typeof text === 'string' ? { en: text, bn: text } : text);

/** The doctor's lines → prescription medicines (same rules as `_rx_medicines()` in backend/app/care.py). */
function demoMedicines(items: RxItemInput[]): Medicine[] {
  return items.flatMap((item, index) => {
    const known = MEDICINES.find((m) => m.id === item.id);
    const name = item.name.trim();
    if (!known && !name) return [];
    const note = asLocalized(item.note);
    const hasNote = note.en.trim().length > 0;
    return [{
      id: known ? known.id : `custom-${index + 1}`,
      name: known ? known.name : { en: name, bn: name },
      dose: item.dose,
      days: item.days,
      note: hasNote ? note : null,
      schedule: scheduleText(item.dose, item.days, hasNote ? note : null),
    }];
  });
}

function buildDemoRx(input: { diagnosis: Localized; items: RxItemInput[]; tests: string[]; followUpDays: number | null; date: string }): Prescription {
  const medicines = demoMedicines(input.items);
  return {
    id: `rx-${DEMO_APPOINTMENT}`,
    appointmentId: DEMO_APPOINTMENT,
    doctorId: DEMO.doctorId,
    hospitalId: 'dhaka-medicare',
    date: input.date,
    diagnosis: input.diagnosis,
    medicines,
    tests: input.tests,
    followUpDate: input.followUpDays ? toIsoDate(addDays(new Date(`${input.date}T12:00:00`), input.followUpDays)) : null,
    courseDays: Math.max(0, ...medicines.map((m) => m.days)),
    patientName: DEMO.patient,
    createdAt: now(),
  };
}

const local: Records & { consulted: boolean } = {
  // The demo story: the visit was two days ago, the report came yesterday.
  prescriptions: [
    buildDemoRx({
      diagnosis: demoPrescription.diagnosis,
      items: demoPrescription.items,
      tests: demoPrescription.tests,
      followUpDays: demoPrescription.followUpInDays,
      date: toIsoDate(addDays(new Date(), -2)),
    }),
  ],
  orders: [],
  checkins: [],
  reports: demoReports(toIsoDate(addDays(new Date(), -1))),
  consulted: false,
};

function demoOption(pharmacy: (typeof demoPharmacies)[number], medicines: Medicine[]): PharmacyOption {
  const have = medicines.filter((m) => m.id in pharmacy.stock);
  return {
    id: pharmacy.id,
    name: pharmacy.name,
    detail: pharmacy.detail,
    price: have.reduce((sum, m) => sum + pharmacy.stock[m.id], 0),
    inStock: have.length,
    total: medicines.length,
    missing: medicines.filter((m) => !(m.id in pharmacy.stock)).map((m) => m.id),
  };
}

function demoOrder(id: string): PharmacyOrder {
  const order = local.orders.find((o) => o.id === id);
  if (!order) throw new ApiError('Order not found', 'http', 404);
  return order;
}

function updateDemoOrder(id: string, changes: Partial<PharmacyOrder>): PharmacyOrder {
  const next = { ...demoOrder(id), ...changes, updatedAt: now() };
  local.orders = local.orders.map((o) => (o.id === id ? next : o));
  return next;
}

/** Pure demo: the patient's live-queue card marks the visit done ("Start consultation" button). */
export function markDemoConsulted() {
  local.consulted = true;
  changed(undefined);
}

export function isDemoConsulted(): boolean {
  return !isBackendConfigured() && local.consulted;
}

/* ---------------------------------- helpers ---------------------------------- */

const enc = encodeURIComponent;
function hasArray<T>(key: string) {
  return (v: unknown): v is T => isRecord(v) && Array.isArray(v[key]);
}
function hasId<T>(v: unknown): v is T {
  return isRecord(v) && typeof v.id === 'string';
}
function isList<T>(v: unknown): v is T[] {
  return Array.isArray(v);
}
const json = (method: string, body?: unknown): RequestInit =>
  body === undefined ? { method } : { method, body: JSON.stringify(body) };

/* ---------------------------------- patient ---------------------------------- */

/** The signed-in patient's prescriptions, pharmacy orders, check-ins and lab reports (newest first). */
export async function fetchRecords(): Promise<Records> {
  if (!isBackendConfigured()) {
    const { prescriptions, orders, checkins, reports } = local;
    return { prescriptions: [...prescriptions], orders: [...orders], checkins: [...checkins], reports: [...reports] };
  }
  return apiRequest('/v1/records/mine', json('GET'), hasArray<Records>('prescriptions'));
}

/** Stock and price of this prescription at each pharmacy. */
export async function fetchRxPharmacies(rx: Prescription): Promise<PharmacyOption[]> {
  if (!isBackendConfigured()) return demoPharmacies.map((p) => demoOption(p, rx.medicines));
  return apiRequest(`/v1/prescriptions/${enc(rx.id)}/pharmacies`, json('GET'), isList<PharmacyOption>);
}

export async function reservePharmacy(rx: Prescription, pharmacyId: string): Promise<PharmacyOrder> {
  if (!isBackendConfigured()) {
    const pharmacy = demoPharmacies.find((p) => p.id === pharmacyId);
    if (!pharmacy) throw new ApiError('Pharmacy not found', 'http', 404);
    const busy = local.orders.find((o) => o.prescriptionId === rx.id && ['accepted', 'partial', 'ready'].includes(o.status));
    if (busy) throw new ApiError('This prescription is already being prepared at a pharmacy', 'http', 409);
    local.orders = local.orders.filter((o) => !(o.prescriptionId === rx.id && o.status === 'requested'));
    const option = demoOption(pharmacy, rx.medicines);
    const order: PharmacyOrder = {
      id: uid('order'), prescriptionId: rx.id, pharmacyId, pharmacyName: pharmacy.name, patientName: rx.patientName,
      phone: '', medicines: rx.medicines, price: option.price, status: 'requested',
      unavailableMedicineIds: option.missing, createdAt: now(), updatedAt: now(),
    };
    local.orders = [order, ...local.orders];
    return changed(order);
  }
  const order = await apiRequest('/v1/pharmacy-orders', json('POST', { prescriptionId: rx.id, pharmacyId }), hasId<PharmacyOrder>);
  return changed(order);
}

export async function submitCheckIn(input: {
  prescription: Prescription | null;
  mood: Mood;
  tempF: number;
  symptoms: CheckInSymptom[];
  tookMeds: boolean;
}): Promise<CheckIn> {
  const body = {
    prescriptionId: input.prescription?.id ?? null, mood: input.mood, tempF: input.tempF,
    symptoms: input.symptoms, tookMeds: input.tookMeds,
  };
  if (!isBackendConfigured()) {
    const today = toIsoDate(new Date());
    const day = input.prescription ? daysBetween(input.prescription.date, today) + 1 : null;
    const checkIn: CheckIn = {
      id: uid('checkin'), ...body, date: today, day,
      redFlag: input.symptoms.length > 0 || input.tempF >= 103, createdAt: now(),
    };
    local.checkins = [checkIn, ...local.checkins];
    return changed(checkIn);
  }
  return changed(await apiRequest('/v1/checkins', json('POST', body), hasId<CheckIn>));
}

export async function markReportViewed(id: string): Promise<LabReport> {
  if (!isBackendConfigured()) {
    local.reports = local.reports.map((r) => (r.id === id ? { ...r, viewed: true } : r));
    return changed(local.reports.find((r) => r.id === id) as LabReport);
  }
  return changed(await apiRequest(`/v1/reports/${enc(id)}/viewed`, json('POST'), hasId<LabReport>));
}

/** Shares the report with the doctor of the patient's latest visit. */
export async function shareReport(id: string): Promise<LabReport> {
  if (!isBackendConfigured()) {
    local.reports = local.reports.map((r) => (r.id === id ? { ...r, sharedWithDoctorId: DEMO.doctorId } : r));
    return changed(local.reports.find((r) => r.id === id) as LabReport);
  }
  return changed(await apiRequest(`/v1/reports/${enc(id)}/share`, json('POST'), hasId<LabReport>));
}

/** Whole days from `from` to `to` (YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/* ---------------------------------- doctor ---------------------------------- */

export async function fetchMedicines(): Promise<{ medicines: Medicine[]; tests: string[] }> {
  if (!isBackendConfigured()) return { medicines: MEDICINES, tests: TESTS };
  return apiRequest('/v1/medicines', json('GET'), hasArray<{ medicines: Medicine[]; tests: string[] }>('medicines'), { auth: false });
}

/** "Send & finish": stores the e-prescription for this visit (and finishes the visit). */
export async function sendPrescription(input: {
  appointmentId: string;
  diagnosis: string;
  /** One line per medicine: dose (morning/noon/night, before/after food), days and a note. */
  items: RxItemInput[];
  tests: string[];
  followUpDays: number | null;
}): Promise<Prescription> {
  if (!isBackendConfigured()) {
    // One device plays every role: only the demo patient's visit shows up on the patient side.
    const rx = buildDemoRx({
      diagnosis: { en: input.diagnosis, bn: input.diagnosis }, items: input.items, tests: input.tests,
      followUpDays: input.followUpDays, date: toIsoDate(new Date()),
    });
    if (input.appointmentId === DEMO_APPOINTMENT) {
      local.prescriptions = [rx, ...local.prescriptions.filter((p) => p.id !== rx.id)];
      local.orders = local.orders.filter((o) => o.prescriptionId !== rx.id);
      local.consulted = true;
    }
    return changed(rx);
  }
  const items = input.items.map((item) => ({
    id: item.id, name: item.name.trim(), dose: item.dose, days: item.days,
    note: (typeof item.note === 'string' ? item.note : item.note.en).trim(),
  }));
  const body = { appointmentId: input.appointmentId, diagnosis: input.diagnosis, tests: input.tests, followUpDays: input.followUpDays, items };
  return changed(await apiRequest('/v1/prescriptions', json('POST', body), hasId<Prescription>));
}

/** Finishes a visit without a prescription. Returns the doctor's queue (null in pure demo mode). */
export async function finishVisit(appointmentId: string): Promise<QueueResponse | null> {
  if (!isBackendConfigured()) {
    if (appointmentId === DEMO_APPOINTMENT) local.consulted = true;
    return changed(null);
  }
  return changed(await apiRequest(`/v1/queue/${enc(appointmentId)}/finish`, json('POST'),
    (v): v is QueueResponse => isRecord(v) && Array.isArray(v.items)));
}

/** The pure-demo appointment id of a serial in the demo queue. */
export function demoAppointmentId(serial: number) {
  return `demo-${serial}`;
}

/** Saves the signed-in doctor's visiting days (0 = Sunday), times ("HH:mm") and fee. Backend only. */
export async function saveSchedule(input: { weekdays: number[]; slotTimes: string[]; fee: number | null }): Promise<ApiDoctor> {
  return changed(await apiRequest('/v1/doctors/me/schedule', json('PUT', input), hasId<ApiDoctor>));
}

/* -------------------------------- front desk -------------------------------- */

/** Registers a walk-in for today (backend). Returns the new serial and the updated queue. */
export async function addWalkIn(
  doctorId: string,
  input: { name: string; phone: string; age: number; reason: string; urgentReason?: UrgentReason | null },
): Promise<{ serialNumber: number; appointmentId: string; queue: QueueResponse }> {
  return changed(await apiRequest(`/v1/queue/${enc(doctorId)}/walk-in`, json('POST', input),
    (v): v is { serialNumber: number; appointmentId: string; queue: QueueResponse } => isRecord(v) && typeof v.serialNumber === 'number'));
}

/* ------------------------------- notifications ------------------------------- */

/** "Your wait got longer because an urgent patient is seen first" (serial unchanged). */
export type QueueNotice = {
  id: string;
  type: 'queue_delay';
  doctorId: string;
  appointmentId: string;
  date: string;
  serial: number;
  reason: UrgentReason;
  delayMinutes: number;
  estimatedMinutes: number;
  read: boolean;
  createdAt: string;
};

/** The signed-in patient's notices, newest first (none without a backend). */
export async function fetchNotifications(): Promise<QueueNotice[]> {
  if (!isBackendConfigured()) return [];
  return apiRequest('/v1/notifications/mine', json('GET'), isList<QueueNotice>);
}

export async function markNotificationRead(id: string): Promise<void> {
  await apiRequest(`/v1/notifications/${enc(id)}/read`, json('POST'), isRecord);
  changed(undefined);
}

/* --------------------------------- pharmacist --------------------------------- */

export async function fetchPharmacyInbox(): Promise<PharmacyInbox> {
  if (!isBackendConfigured()) {
    const first = local.orders[0];
    return { pharmacy: first ? { id: first.pharmacyId, name: first.pharmacyName } : null, orders: [...local.orders] };
  }
  return apiRequest('/v1/pharmacy/orders', json('GET'), hasArray<PharmacyInbox>('orders'));
}

export async function respondOrder(
  id: string,
  status: 'accepted' | 'partial' | 'rejected',
  unavailableIds: string[] = [],
): Promise<PharmacyOrder> {
  if (!isBackendConfigured()) {
    const order = demoOrder(id);
    if (order.status !== 'requested') throw new ApiError('This order was already answered', 'http', 409);
    const ids = order.medicines.map((m) => m.id);
    let next = status;
    let unavailable = status === 'partial' ? unavailableIds.filter((i) => ids.includes(i)) : [];
    if (next === 'partial' && unavailable.length === 0) next = 'accepted';
    if (next === 'partial' && unavailable.length === ids.length) next = 'rejected';
    if (next !== 'partial') unavailable = [];
    const stock = demoPharmacies.find((p) => p.id === order.pharmacyId)?.stock ?? {};
    const price = ids.filter((i) => !unavailable.includes(i)).reduce((sum, i) => sum + (stock[i] ?? 0), 0);
    return changed(updateDemoOrder(id, { status: next, unavailableMedicineIds: unavailable, price }));
  }
  return changed(await apiRequest(`/v1/pharmacy-orders/${enc(id)}/respond`, json('POST', { status, unavailableIds }), hasId<PharmacyOrder>));
}

export async function markOrderReady(id: string): Promise<PharmacyOrder> {
  if (!isBackendConfigured()) {
    const order = demoOrder(id);
    if (order.status !== 'accepted' && order.status !== 'partial') {
      throw new ApiError('Only an accepted order can be marked ready', 'http', 409);
    }
    return changed(updateDemoOrder(id, { status: 'ready' }));
  }
  return changed(await apiRequest(`/v1/pharmacy-orders/${enc(id)}/ready`, json('POST'), hasId<PharmacyOrder>));
}

/* -------------------------------- super admin -------------------------------- */

let demoApproved: Record<string, boolean> = Object.fromEntries(HOSPITALS.map((h) => [h.id, h.approved]));

function demoOverview(): AdminOverview {
  return {
    totals: {
      hospitals: HOSPITALS.length,
      doctors: HOSPITALS.reduce((sum, h) => sum + h.doctors, 0),
      patients: PLATFORM.patients,
      aiChatsToday: PLATFORM.aiChatsToday,
    },
    hospitals: HOSPITALS.map((h) => ({ id: h.id, name: h.name, approved: demoApproved[h.id], doctors: h.doctors, patientsToday: h.patientsToday })),
  };
}

const isOverview = (v: unknown): v is AdminOverview => isRecord(v) && isRecord(v.totals) && Array.isArray(v.hospitals);

export async function fetchAdminOverview(): Promise<AdminOverview> {
  if (!isBackendConfigured()) return demoOverview();
  return apiRequest('/v1/admin/overview', json('GET'), isOverview);
}

export async function approveHospital(id: string): Promise<AdminOverview> {
  if (!isBackendConfigured()) {
    demoApproved = { ...demoApproved, [id]: true };
    return demoOverview();
  }
  return apiRequest(`/v1/admin/hospitals/${enc(id)}/approve`, json('POST'), isOverview);
}
