import type { Language } from '../constants/i18n';
import { DEMO_MODE_FLAG, setOffline } from './connection';

const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL?.replace(/\/+$/, '');
/** Default per-request timeout (a Vercel cold start plus a MongoDB connection can take several seconds). */
const REQUEST_TIMEOUT_MS = 20_000;
/** AI calls: the backend waits up to 8 s for Gemini, on top of a possible cold start. */
const AI_TIMEOUT_MS = 25_000;
/** GET only: wait this long, then try once more after a network error, timeout or 5xx. */
const GET_RETRY_DELAY_MS = 1_500;
let accessTokenProvider: (() => Promise<string | null>) | undefined;

export function setAccessTokenProvider(provider: () => Promise<string | null>) {
  accessTokenProvider = provider;
}

export type RiskLevel = 'low' | 'moderate' | 'high' | 'emergency';

export type SymptomAgentReply = {
  conversationId: string;
  reply: string;
  riskLevel: RiskLevel;
  requiresUrgentCare: boolean;
  suggestedSpecialty?: string;
  /** The app's department id for the "book" button (e.g. psychiatry), when the backend detected one. */
  department?: string;
  /** False when no symptom has been described yet ("hello", only "I'm pregnant"): no risk level is shown. */
  assessed?: boolean;
  sources: { title: string; url?: string }[];
};

export type PaymentMethod = 'cash_at_chamber' | 'bkash' | 'nagad' | 'card';
export type PaymentStatus = 'paid' | 'pay_at_chamber';

/** Demo payment record. No PIN, OTP, CVV or card number is ever kept. */
export type PaymentInfo = {
  method: PaymentMethod;
  status: PaymentStatus;
  transactionId?: string;
  amount: number;
  /** ISO time the demo payment succeeded. */
  paidAt?: string;
};

/** Who the visit is for. forSelf: the signed-in user (the server uses their profile). */
export type ApiPatient = {
  forSelf: boolean;
  name: string;
  age: string;
  gender: 'female' | 'male' | 'other' | '';
  relation: string;
  phone: string;
};

export type CreateAppointmentInput = {
  doctorId: string;
  chamberId: string;
  date: string;
  /** 24h "HH:mm", one of the doctor's visiting times. */
  time: string;
  patient: ApiPatient;
  reason: string;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  transactionId?: string;
  amount?: number;
  idempotencyKey: string;
};

/** Same shape as `Appointment` in src/services/data.ts (built by the server). */
export type ApiAppointment = {
  id: string;
  doctorId: string;
  hospitalId: string;
  departmentId: string;
  chamberId: string;
  date: string;
  time: string;
  serial: number;
  fee: number;
  patient: ApiPatient;
  reason: string;
  payment: PaymentInfo;
  /** 'completed' once the doctor has finished the visit. */
  status: 'upcoming' | 'cancelled' | 'completed';
  checkedIn?: boolean;
  createdAt: string;
};

export type AppointmentConfirmation = {
  appointmentId: string;
  serialNumber: string;
  estimatedTime: string;
  appointment: ApiAppointment;
};

/**
 * Why a request failed:
 * - network: no answer at all (no connection, DNS, CORS, server down)
 * - timeout: no answer within the timeout
 * - http: the server answered with a non-2xx status (see `status`, and `code` when the backend sent one)
 * - invalid_response: 2xx, but the body was not what the app expects
 * - not_configured: EXPO_PUBLIC_API_URL is not set
 * - unauthorized: no token could be obtained for an endpoint that needs one
 */
export type ApiErrorKind = 'network' | 'timeout' | 'http' | 'invalid_response' | 'not_configured' | 'unauthorized';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly kind: ApiErrorKind,
    readonly status?: number,
    /** Machine-readable reason from the backend, e.g. "phone_taken". */
    readonly code?: string,
    /** Extra numbers the backend sent with the error, e.g. retryAfter / attemptsLeft for SMS codes. */
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Network error, timeout or 5xx: worth trying again (a 4xx is a real answer). */
  get transient() {
    return this.kind === 'network' || this.kind === 'timeout' || (this.kind === 'http' && (this.status ?? 0) >= 500);
  }
}

/** Gateway errors mean the backend itself was not reachable (e.g. a Vercel cold start that timed out). */
const UNREACHABLE_STATUSES = new Set([502, 503, 504]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * One fetch with a timeout. Keeps the global offline flag up to date: on for a network failure, timeout or
 * gateway error; off as soon as the server answers with anything below 500.
 */
async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<{ response: Response; body: unknown }> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: controller.signal });
    } catch {
      setOffline(true);
      throw timedOut
        ? new ApiError('The health service took too long to answer.', 'timeout')
        : new ApiError('Could not reach the health service.', 'network');
    }
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      if (timedOut) {
        setOffline(true);
        throw new ApiError('The health service took too long to answer.', 'timeout');
      }
      body = null;
    }
    if (UNREACHABLE_STATUSES.has(response.status)) setOffline(true);
    else if (response.status < 500) setOffline(false);
    return { response, body };
  } finally {
    clearTimeout(timer);
  }
}

type RequestOptions = {
  /** `auth: false` for log in / sign up / forgot password / health, which have no token yet. */
  auth?: boolean;
  /** With `auth: false`: still send the user's token when signed in, so the booking belongs to their account. */
  sendToken?: boolean;
  timeoutMs?: number;
};

async function requestOnce<T>(
  url: string,
  init: RequestInit,
  validate: (value: unknown) => value is T,
  timeoutMs: number,
): Promise<T> {
  const { response, body } = await fetchWithTimeout(url, init, timeoutMs);
  if (!response.ok) {
    const message = isRecord(body) && isRecord(body.error) && typeof body.error.message === 'string'
      ? body.error.message
      : `Health service request failed (${response.status}).`;
    const code = isRecord(body) && isRecord(body.error) && typeof body.error.code === 'string' ? body.error.code : undefined;
    const details = isRecord(body) && isRecord(body.error) ? body.error : {};
    throw new ApiError(message, 'http', response.status, code, details);
  }
  if (!validate(body)) {
    throw new ApiError('Health service returned an unexpected response.', 'invalid_response', response.status);
  }
  return body;
}

/**
 * Calls the backend. Always throws an ApiError on failure (never returns demo data).
 * GET requests are retried once after ~1.5 s on a network error, timeout or 5xx; other methods never are.
 */
async function request<T>(
  path: string,
  init: RequestInit,
  validate: (value: unknown) => value is T,
  options: RequestOptions = {},
): Promise<T> {
  const auth = options.auth ?? true;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  if (!API_BASE_URL) {
    throw new ApiError('Backend is not configured. Set EXPO_PUBLIC_API_URL.', 'not_configured');
  }
  if (auth && !accessTokenProvider) {
    throw new ApiError('Authentication is not configured. Sign in before using the health service.', 'unauthorized');
  }

  const url = `${API_BASE_URL}${path}`;
  const attempt = async () => {
    let accessToken: string | null | undefined = options.sendToken ? authToken : undefined;
    if (auth) {
      try {
        accessToken = await accessTokenProvider?.();
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError('Could not authorize this request. Please sign in again.', 'unauthorized');
      }
      if (!accessToken) {
        throw new ApiError('Sign in before using the health service.', 'unauthorized');
      }
    }
    return requestOnce(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init.headers,
      },
    }, validate, timeoutMs);
  };

  const isGet = (init.method ?? 'GET').toUpperCase() === 'GET';
  try {
    return await attempt();
  } catch (error) {
    if (!isGet || !(error instanceof ApiError) || !error.transient) throw error;
    await wait(GET_RETRY_DELAY_MS);
    return attempt();
  }
}

function isSymptomAgentReply(value: unknown): value is SymptomAgentReply {
  if (!isRecord(value)) return false;
  return typeof value.conversationId === 'string'
    && typeof value.reply === 'string'
    && ['low', 'moderate', 'high', 'emergency'].includes(String(value.riskLevel))
    && typeof value.requiresUrgentCare === 'boolean'
    && (value.suggestedSpecialty === undefined || typeof value.suggestedSpecialty === 'string')
    && Array.isArray(value.sources)
    && value.sources.every((source) => isRecord(source)
      && typeof source.title === 'string'
      && (source.url === undefined || typeof source.url === 'string'));
}

function isApiAppointment(value: unknown): value is ApiAppointment {
  return isRecord(value) && typeof value.id === 'string' && typeof value.doctorId === 'string'
    && typeof value.serial === 'number' && typeof value.date === 'string' && isRecord(value.patient);
}

function isAppointmentConfirmation(value: unknown): value is AppointmentConfirmation {
  return isRecord(value)
    && typeof value.appointmentId === 'string'
    && typeof value.serialNumber === 'string'
    && typeof value.estimatedTime === 'string'
    && isApiAppointment(value.appointment);
}

export function isBackendConfigured() {
  return Boolean(API_BASE_URL);
}

/**
 * True when reads may fall back to mock data: EXPO_PUBLIC_DEMO_MODE="true", or no backend is configured
 * (then there is nothing to ask). Writes never fake success while a backend is configured.
 */
export function isDemoMode() {
  return DEMO_MODE_FLAG || !API_BASE_URL;
}

/** GET /health: the backend is up and can reach MongoDB. */
export function checkHealth(): Promise<{ ok: boolean }> {
  return request(
    '/health',
    { method: 'GET' },
    (value): value is { ok: boolean } => isRecord(value) && value.ok === true,
    { auth: false },
  );
}

/** App start: wake the backend (Vercel cold start) so the first real request is fast. Errors only set the banner. */
export function warmUpBackend() {
  if (!API_BASE_URL) return;
  checkHealth().catch(() => undefined);
}

export function sendSymptomMessage(input: {
  conversationId: string;
  message: string;
  language: Language;
}): Promise<SymptomAgentReply> {
  return request(
    '/v1/ai/agents/symptom-triage/messages',
    {
      method: 'POST',
      body: JSON.stringify({
        ...input,
        consent: { granted: true, policyVersion: 'ai-guidance-v1' },
      }),
    },
    isSymptomAgentReply,
    { timeoutMs: AI_TIMEOUT_MS },
  );
}

/** One message of a saved AI chat, as the app shows it. */
export type ChatMessageRecord = {
  role: 'user' | 'assistant';
  text: string;
  risk?: RiskLevel;
  requiresUrgentCare?: boolean;
  specialty?: string;
  department?: string;
  /** Agent chats: the tool-result cards shown with this reply. */
  cards?: ({ type: string } & Record<string, unknown>)[];
};
export type ChatSummary = { id: string; title: string; updatedAt: string };
export type ChatRecord = ChatSummary & { messages: ChatMessageRecord[] };

const isChatSummary = (value: unknown): value is ChatSummary =>
  isRecord(value) && typeof value.id === 'string' && typeof value.title === 'string' && typeof value.updatedAt === 'string';
const isChatMessage = (value: unknown): value is ChatMessageRecord =>
  isRecord(value) && (value.role === 'user' || value.role === 'assistant') && typeof value.text === 'string';

/** The signed-in user's AI chats on the server: the same list on every device. */
export function listChats(): Promise<ChatSummary[]> {
  return request('/v1/ai/agents/symptom-triage/conversations', { method: 'GET' }, isArrayOf<ChatSummary>(isChatSummary));
}

export function getChat(id: string): Promise<ChatRecord> {
  return request(`/v1/ai/agents/symptom-triage/conversations/${encodeURIComponent(id)}`, { method: 'GET' },
    (value): value is ChatRecord => isChatSummary(value) && Array.isArray((value as ChatRecord).messages)
      && (value as ChatRecord).messages.every(isChatMessage));
}

export function deleteChatOnServer(id: string): Promise<{ ok: boolean }> {
  return request(`/v1/ai/agents/symptom-triage/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' },
    (value): value is { ok: boolean } => isRecord(value) && value.ok === true);
}

export function transcribeAudio(input: {
  audioBase64: string;
  mimeType: string;
  language: Language;
}): Promise<{ text: string }> {
  return request(
    '/v1/ai/transcribe',
    { method: 'POST', body: JSON.stringify(input) },
    (value): value is { text: string } => isRecord(value) && typeof value.text === 'string',
    { auth: false, timeoutMs: AI_TIMEOUT_MS },
  );
}

export function createAppointment(input: CreateAppointmentInput): Promise<AppointmentConfirmation> {
  const { idempotencyKey, ...body } = input;
  return request(
    '/v1/appointments',
    {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(body),
    },
    isAppointmentConfirmation,
  );
}

/** The signed-in patient's own appointments (newest first). */
export function fetchMyAppointments(): Promise<ApiAppointment[]> {
  return request('/v1/appointments/mine', { method: 'GET' },
    (value): value is ApiAppointment[] => Array.isArray(value) && value.every(isApiAppointment));
}

export function cancelAppointmentApi(id: string): Promise<ApiAppointment> {
  return request(`/v1/appointments/${encodeURIComponent(id)}/cancel`, { method: 'POST' }, isApiAppointment);
}

/* ------------------------- Demo auth (backend demo-login) ------------------------ */

type BackendRole = 'patient' | 'receptionist' | 'doctor' | 'hospitalAdmin' | 'superAdmin';
const BACKEND_ROLES: readonly BackendRole[] = ['patient', 'receptionist', 'doctor', 'hospitalAdmin', 'superAdmin'];
let backendRole: BackendRole = 'patient';
let cachedToken: { role: BackendRole; token: string } | null = null;

/** Demo mode only: without a user token, requests use the seeded demo account of this role. */
export function setBackendRole(role: string | null | undefined) {
  const next: BackendRole = BACKEND_ROLES.find((r) => r === role) ?? 'patient';
  if (next !== backendRole) cachedToken = null;
  backendRole = next;
}

/** Real session token from POST /v1/auth/login or /register; used instead of the demo token while set. */
let authToken: string | null = null;

export function setAuthToken(token: string | null) {
  authToken = token;
}

export function hasAuthToken() {
  return authToken !== null;
}

async function getDemoToken(): Promise<string | null> {
  if (!API_BASE_URL) return null;
  if (authToken) return authToken;
  // Outside demo mode there is no token without the user's own session: the request is refused ("please log in
  // again") and the screen shows that. It never borrows a seeded demo account: a new user must not see the demo patient.
  if (!isDemoMode()) return null;
  if (cachedToken?.role === backendRole) return cachedToken.token;
  const role = backendRole;
  // Network errors and timeouts throw a typed ApiError (and set the offline flag); a refusal returns null.
  const { response, body } = await fetchWithTimeout(
    `${API_BASE_URL}/v1/auth/demo-login`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ role }),
    },
    REQUEST_TIMEOUT_MS,
  );
  if (response.status >= 500) {
    throw new ApiError(`Health service request failed (${response.status}).`, 'http', response.status);
  }
  if (!response.ok || !isRecord(body) || typeof body.token !== 'string') return null;
  cachedToken = { role, token: body.token };
  return body.token;
}

/** Registers the demo-login token as the access token for every API request. */
export function initDemoAuth() {
  setAccessTokenProvider(getDemoToken);
}

/* ---------------------------------- Doctors ---------------------------------- */

type Localized = { en: string; bn: string };

export type ApiChamber = {
  hospitalId: string;
  chamberId: string;
  room: Localized;
  days: Localized;
  weekdays: number[];
};

export type ApiDoctor = {
  id: string;
  name: Localized;
  initials: Localized;
  specialty: Localized;
  degrees: Localized;
  rating: number;
  fee: number;
  hospitalId: string;
  departmentId: string;
  chambers: ApiChamber[];
  /** 24h "HH:mm" visiting times. */
  slotTimes: string[];
};

export type ApiHospital = {
  id: string; name: Localized; area: Localized; address: Localized; lat: number; lng: number;
  beds?: Record<'general' | 'cabin' | 'icu' | 'ccu' | 'nicu', { total: number; available: number }>;
  emergency24h?: boolean;
};
export type ApiDepartment = { id: string; name: Localized };

/* ------------------------------ Emergency beds ------------------------------ */
export type ApiBedType = 'general' | 'cabin' | 'icu' | 'ccu' | 'nicu';
export type ApiBedHospital = Omit<ApiHospital, 'beds'> & {
  beds: Record<ApiBedType, { total: number; available: number }>;
};
export type ApiBedRequest = {
  id: string; reference: string; hospitalId: string; hospitalName: Localized; bedType: ApiBedType;
  status: 'held' | 'cancelled' | 'expired'; createdAt: string; expiresAt: string;
};

const isBedHospital = (v: unknown) => isRecord(v) && typeof v.id === 'string' && isRecord(v.name) && isRecord(v.beds);

/** GET /v1/beds: free beds per type at Dhaka hospitals (public, like the catalog). */
export function fetchBedHospitals(): Promise<ApiBedHospital[]> {
  return request('/v1/beds', { method: 'GET' }, isArrayOf<ApiBedHospital>(isBedHospital), { auth: false });
}

/** POST /v1/beds/requests: holds one bed for 30 minutes. 409 no_bed_free when it was just taken. */
export function postBedRequest(body: { hospitalId: string; bedType: ApiBedType; patientName?: string; phone?: string }) {
  return request('/v1/beds/requests', { method: 'POST', body: JSON.stringify(body) },
    (v): v is { request: ApiBedRequest; hospital: ApiBedHospital } =>
      isRecord(v) && isRecord(v.request) && typeof v.request.reference === 'string' && isBedHospital(v.hospital),
    { auth: false, sendToken: true });
}

/** POST /v1/beds/requests/{id}/cancel: gives the held bed back. */
export function cancelBedRequest(id: string) {
  return request(`/v1/beds/requests/${encodeURIComponent(id)}/cancel`, { method: 'POST' },
    (v): v is { ok: boolean } => isRecord(v) && v.ok === true, { auth: false, sendToken: true });
}
/* ------------------------------ Ambulances ------------------------------ */
export type ApiAmbulanceType = 'basic' | 'ac' | 'icu';
export type ApiAmbulance = {
  id: string; name: Localized; area: Localized; lat: number; lng: number; phone: string; type: ApiAmbulanceType;
  /** Hospital this fleet belongs to (bed finder / catalog id), null for a private service. */
  hospitalId: string | null;
  units: number; available: number; baseFare: number; farePerKm: number;
  oxygen: boolean; paramedic: boolean; available24h: boolean;
};
export type ApiAmbulanceRequest = {
  id: string; reference: string; ambulanceId: string; ambulanceName: Localized; type: ApiAmbulanceType;
  driverPhone: string; pickup: string; etaMinutes: number;
  /** booked = waiting for a vehicle (or, at a hospital without a vehicle list, on its way); assigned = the hospital
   *  sent a vehicle (plate and driver below). */
  status: 'booked' | 'assigned' | 'cancelled' | 'completed'; createdAt: string; endsAt: string;
  vehicleId?: string | null; plate?: string; driverName?: string;
  /** Set when the hospital (not the patient) cancelled it. */
  cancelledBy?: 'hospital';
  /** Demo mode only: the account on this device that booked it. */
  bookedBy?: string;
  /** Where to send the vehicle: a map point when known (home pin or the phone's location), else text only. */
  pickupLat?: number | null; pickupLng?: number | null;
  /** home = the patient's saved home address, current = the phone's location, area = typed / picked by hand. */
  pickupSource?: ApiPickupSource;
  /** Fleet's hospital (null = private service), and who asked: shown to the hospital that dispatches. */
  hospitalId?: string | null; patientName?: string; phone?: string | null;
};
export type ApiPickupSource = 'home' | 'current' | 'area';

const isAmbulance = (v: unknown) => isRecord(v) && typeof v.id === 'string' && isRecord(v.name) && typeof v.available === 'number';

/** GET /v1/ambulances: ambulance services and how many vehicles are free now (public). */
export function fetchAmbulances(): Promise<ApiAmbulance[]> {
  return request('/v1/ambulances', { method: 'GET' }, isArrayOf<ApiAmbulance>(isAmbulance), { auth: false });
}

/** POST /v1/ambulances/requests: books one vehicle. 409 no_ambulance_free when the last one was just taken. */
export function postAmbulanceRequest(body: {
  ambulanceId: string; pickup?: string; patientName?: string; phone?: string; distanceKm?: number;
  pickupLat?: number; pickupLng?: number; pickupSource?: ApiPickupSource;
}) {
  return request('/v1/ambulances/requests', { method: 'POST', body: JSON.stringify(body) },
    (v): v is { request: ApiAmbulanceRequest; ambulance: ApiAmbulance } =>
      isRecord(v) && isRecord(v.request) && typeof v.request.reference === 'string' && isAmbulance(v.ambulance),
    { auth: false, sendToken: true });
}

/** GET /v1/ambulances/requests: hospital staff's dispatch list (their fleet's bookings with pickup location). */
export function fetchAmbulanceRequests(): Promise<ApiAmbulanceRequest[]> {
  return request('/v1/ambulances/requests', { method: 'GET' },
    isArrayOf<ApiAmbulanceRequest>((v) => isRecord(v) && typeof v.id === 'string' && typeof v.reference === 'string'));
}

/** GET /v1/ambulances/requests/{id}/status: the patient's own booking, also after it ended (vehicle sent, cancelled). */
export function fetchAmbulanceBooking(id: string): Promise<ApiAmbulanceRequest> {
  return request(`/v1/ambulances/requests/${encodeURIComponent(id)}/status`, { method: 'GET' },
    (v): v is ApiAmbulanceRequest => isRecord(v) && typeof v.id === 'string' && typeof v.status === 'string', { auth: false, sendToken: true });
}

/** POST /v1/ambulances/requests/{id}/cancel: gives the vehicle back. */
export function cancelAmbulanceRequest(id: string) {
  return request(`/v1/ambulances/requests/${encodeURIComponent(id)}/cancel`, { method: 'POST' },
    (v): v is { ok: boolean } => isRecord(v) && v.ok === true, { auth: false, sendToken: true });
}
export type ApiSlot = { time: string; available: boolean };

const isArrayOf = <T,>(check: (item: unknown) => boolean) => (value: unknown): value is T[] =>
  Array.isArray(value) && value.every(check);

const isApiDoctor = (value: unknown) => isRecord(value) && typeof value.id === 'string' && isRecord(value.name)
  && Array.isArray(value.chambers) && Array.isArray(value.slotTimes);

/* The catalog is public: it is also needed on the sign-up screen, before anyone is signed in. */

export function fetchDoctors(): Promise<ApiDoctor[]> {
  return request('/v1/doctors', { method: 'GET' }, isArrayOf<ApiDoctor>(isApiDoctor), { auth: false });
}

export function fetchHospitals(): Promise<ApiHospital[]> {
  return request('/v1/hospitals', { method: 'GET' },
    isArrayOf<ApiHospital>((v) => isRecord(v) && typeof v.id === 'string' && isRecord(v.name)), { auth: false });
}

export function fetchDepartments(): Promise<ApiDepartment[]> {
  return request('/v1/departments', { method: 'GET' },
    isArrayOf<ApiDepartment>((v) => isRecord(v) && typeof v.id === 'string' && isRecord(v.name)), { auth: false });
}

export function fetchSlots(doctorId: string, date: string): Promise<ApiSlot[]> {
  return request(`/v1/doctors/${encodeURIComponent(doctorId)}/slots?date=${encodeURIComponent(date)}`, { method: 'GET' },
    isArrayOf<ApiSlot>((v) => isRecord(v) && typeof v.time === 'string' && typeof v.available === 'boolean'), { auth: false });
}

/** Staff: the doctors whose queue this user works with (a doctor: themself; front desk / admin: their hospital). */
export type Workplace = { role: string; hospitalId: string | null; doctorIds: string[] };

export function fetchWorkplace(): Promise<Workplace> {
  return request('/v1/users/me/workplace', { method: 'GET' },
    (v): v is Workplace => isRecord(v) && Array.isArray(v.doctorIds));
}

/* ----------------------------------- Queue ----------------------------------- */

export type QueueItem = {
  appointmentId: string;
  serialNumber: number;
  patientName: Localized;
  phone: string;
  age: number;
  summary: Localized;
  checkedIn: boolean;
  noShow: boolean;
  /** Registered at the front desk without a booking. */
  walkIn?: boolean;
  /** Urgent priority: called before the others (the serial number never changes). */
  priority?: boolean;
  priorityReason?: UrgentReason | null;
  priorityAt?: string | null;
  /** From the server's calling order (urgent first, then serial): patients called before this one. */
  ahead?: number;
  estimatedMinutes?: number;
  /** Extra wait caused by urgent patients with a later serial who are seen first. */
  delayMinutes?: number;
  status: 'done' | 'serving' | 'waiting' | 'no_show';
  /** 24h "HH:mm" of the booking (missing for walk-ins / older rows). */
  time?: string | null;
  paymentMethod?: PaymentMethod;
  paymentStatus?: PaymentStatus;
  transactionId?: string | null;
  amount?: number;
};

/** One doctor's list for one day. Patients only get their own rows in `items`. */
export type QueueResponse = { doctorId: string; date?: string; nowServing: number; items: QueueItem[] };

function isQueueResponse(value: unknown): value is QueueResponse {
  return isRecord(value) && typeof value.doctorId === 'string' && typeof value.nowServing === 'number'
    && Array.isArray(value.items);
}

const enc = encodeURIComponent;

/** `date` (YYYY-MM-DD) defaults to today on the server. */
export function fetchQueue(doctorId: string, date?: string): Promise<QueueResponse> {
  const query = date ? `?date=${enc(date)}` : '';
  return request(`/v1/queue/${enc(doctorId)}${query}`, { method: 'GET' }, isQueueResponse);
}

/** GET /v1/queue/{doctorId}/upcoming: staff only, the doctor's bookings after today, soonest first. */
export function fetchUpcomingQueue(doctorId: string): Promise<(QueueItem & { date: string })[]> {
  return request(`/v1/queue/${enc(doctorId)}/upcoming`, { method: 'GET' },
    isArrayOf<QueueItem & { date: string }>((v) => isRecord(v) && typeof v.appointmentId === 'string' && typeof v.date === 'string'));
}

export function checkInAppointment(appointmentId: string): Promise<QueueResponse> {
  return request(`/v1/queue/${enc(appointmentId)}/check-in`, { method: 'POST' }, isQueueResponse);
}

export function markNoShow(appointmentId: string): Promise<QueueResponse> {
  return request(`/v1/queue/${enc(appointmentId)}/no-show`, { method: 'POST' }, isQueueResponse);
}

export function restoreAppointment(appointmentId: string): Promise<QueueResponse> {
  return request(`/v1/queue/${enc(appointmentId)}/restore`, { method: 'POST' }, isQueueResponse);
}

export type UrgentReason = 'high_fever' | 'severe_pain' | 'breathing' | 'very_weak' | 'abnormal_report' | 'other';

/** Front desk / doctor: see this patient first. Patients whose wait gets longer are notified by the server. */
export function setUrgent(appointmentId: string, reason: UrgentReason): Promise<QueueResponse> {
  return request(`/v1/queue/${enc(appointmentId)}/priority`, { method: 'POST', body: JSON.stringify({ reason }) }, isQueueResponse);
}

export function clearUrgent(appointmentId: string): Promise<QueueResponse> {
  return request(`/v1/queue/${enc(appointmentId)}/priority/remove`, { method: 'POST' }, isQueueResponse);
}

export function callNextPatient(doctorId: string): Promise<QueueResponse> {
  return request(`/v1/queue/${enc(doctorId)}/call-next`, { method: 'POST' }, isQueueResponse);
}

/* ------------------------------- Emergency alerts ------------------------------ */

export type EmergencyAlert = {
  id: string;
  patientName: string;
  phone: string | null;
  message: string;
  location: string | null;
  source: 'sos' | 'ai-triage' | 'checkin';
  status: 'open' | 'acknowledged' | 'resolved';
  createdAt: string;
  updatedAt: string | null;
};

function isAlert(value: unknown): value is EmergencyAlert {
  return isRecord(value) && typeof value.id === 'string';
}

export function postEmergencyAlert(input: {
  patientName?: string;
  phone?: string;
  message?: string;
  source?: EmergencyAlert['source'];
}): Promise<EmergencyAlert> {
  return request('/v1/emergency/alerts', { method: 'POST', body: JSON.stringify(input) }, isAlert);
}

export function fetchEmergencyAlerts(): Promise<EmergencyAlert[]> {
  return request('/v1/emergency/alerts', { method: 'GET' }, (value): value is EmergencyAlert[] => Array.isArray(value));
}

export function updateEmergencyAlert(id: string, status: 'acknowledged' | 'resolved'): Promise<EmergencyAlert> {
  return request(`/v1/emergency/alerts/${enc(id)}`, { method: 'PATCH', body: JSON.stringify({ status }) }, isAlert);
}

/* ------------------------------- Accounts (users) ------------------------------ */

/** Matches `Profile` in src/services/data.ts and backend/app/accounts.py. */
export type ApiProfile = import('./data').Profile;
export type ApiSession = { token: string; profile: ApiProfile };

const isSession = (value: unknown): value is ApiSession =>
  isRecord(value) && typeof value.token === 'string' && isRecord(value.profile);
const isProfile = (value: unknown): value is ApiProfile => isRecord(value) && typeof value.phone === 'string';
const isOk = (value: unknown): value is Record<string, unknown> => isRecord(value);

/** Sign-up needs the token from apiVerifyOtp('signup', phone, code). */
export function apiRegister(profile: ApiProfile, password: string, verificationToken: string): Promise<ApiSession> {
  return request('/v1/auth/register', { method: 'POST', body: JSON.stringify({ password, profile, verificationToken }) }, isSession, { auth: false });
}

export type OtpPurpose = 'signup' | 'reset';
/**
 * `to` is the masked phone number; times are in seconds. While SMS is paused the server answers with
 * delivery "screen" and the code itself, which the app shows to the user.
 */
export type OtpSent = { sent: true; to: string; expiresIn: number; resendIn: number; delivery?: 'sms' | 'screen'; code?: string };
/** Password reset while codes are shown on screen: the account's details, checked by the server. */
export type OtpIdentity = { name: string; dob?: string; age?: string };

const isOtpSent = (value: unknown): value is OtpSent =>
  isRecord(value) && value.sent === true && typeof value.to === 'string' && typeof value.resendIn === 'number';
const isOtpVerified = (value: unknown): value is { verificationToken: string } =>
  isRecord(value) && typeof value.verificationToken === 'string';

/** Ask for a 6-digit code. Sign-up: the new number. Reset: the account's phone or email (+ identity while on screen). */
export function apiSendOtp(purpose: OtpPurpose, identifier: string, identity?: OtpIdentity): Promise<OtpSent> {
  return request('/v1/auth/otp/send', { method: 'POST', body: JSON.stringify({ purpose, identifier, ...identity }) }, isOtpSent, { auth: false });
}

/** Check the SMS code; returns a single-use verification token for register / reset-password. */
export async function apiVerifyOtp(purpose: OtpPurpose, identifier: string, code: string): Promise<string> {
  const body = await request('/v1/auth/otp/verify', { method: 'POST', body: JSON.stringify({ purpose, identifier, code }) }, isOtpVerified, { auth: false });
  return body.verificationToken;
}

/** mustChangePassword: a login made by the hospital admin still has its one-time password (see profile too). */
export function apiLogin(identifier: string, password: string): Promise<ApiSession & { mustChangePassword?: boolean }> {
  return request('/v1/auth/login', { method: 'POST', body: JSON.stringify({ identifier, password }) }, isSession, { auth: false });
}

/** Set a new password with the token from apiVerifyOtp('reset', ...). */
export function apiResetPassword(verificationToken: string, newPassword: string) {
  return request('/v1/auth/reset-password', { method: 'POST', body: JSON.stringify({ verificationToken, newPassword }) }, isOk, { auth: false });
}

export function apiGetMe(): Promise<ApiProfile> {
  return request('/v1/users/me', { method: 'GET' }, isProfile);
}

export function apiUpdateMe(patch: Partial<ApiProfile>): Promise<ApiProfile> {
  return request('/v1/users/me', { method: 'PUT', body: JSON.stringify(patch) }, isProfile);
}

/** A staff account that signed up itself and waits for an admin (GET /v1/admin/staff/pending). */
export type PendingStaff = {
  phone: string;
  role: 'doctor' | 'receptionist' | 'hospitalAdmin';
  name: string;
  approval: 'approved' | 'pending' | 'rejected';
  bmdc: string;
  departmentId: string;
  staffId: string;
  designation: string;
  organization: string;
  hospitalId: string;
  hospitalName: { en: string; bn: string };
  requestedAt: string;
};

const isPendingStaff = (value: unknown): value is PendingStaff =>
  isRecord(value) && typeof value.phone === 'string' && typeof value.role === 'string' && isRecord(value.hospitalName);
const isPendingList = (value: unknown): value is PendingStaff[] => Array.isArray(value) && value.every(isPendingStaff);

export function apiPendingStaff(): Promise<PendingStaff[]> {
  return request('/v1/admin/staff/pending', { method: 'GET' }, isPendingList);
}

export function apiDecideStaff(phone: string, approve: boolean): Promise<PendingStaff> {
  return request(`/v1/admin/staff/${encodeURIComponent(phone)}/decision`, { method: 'POST', body: JSON.stringify({ approve }) }, isPendingStaff);
}

export function apiChangePassword(currentPassword: string, newPassword: string) {
  return request('/v1/users/me/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) }, isOk);
}

/* ------------------------- shared with other services ------------------------- */

/** The same client (timeouts, GET retry, typed ApiError, offline flag) for the other service modules (care.ts). */
export { isRecord, request as apiRequest };
export type { RequestOptions };

/** Approximate location from the caller's IP address (GET /v1/geo/ip, ip-api.com behind the server). */
export type IpLocation = {
  city: string;
  district: string;
  region: string;
  country: string;
  countryCode: string;
  lat: number;
  lng: number;
  approximate: true;
};

const isIpLocation = (value: unknown): value is IpLocation =>
  isRecord(value) && typeof value.lat === 'number' && typeof value.lng === 'number' && typeof value.countryCode === 'string';

export function fetchIpLocation(): Promise<IpLocation> {
  return request('/v1/geo/ip', { method: 'GET' }, isIpLocation, { auth: false });
}

/* -------------------------- Mass emergency (many victims) -------------------------- */

export type MassType = 'collapse' | 'fire' | 'road' | 'other';
export type MassVictims = 'unknown' | 'under10' | '10to50' | 'over50';
export type MassReply = { beds: number; ambulances: number; at: string };

type MassBase = {
  id: string; type: MassType; victims: MassVictims; place: string; lat: number | null; lng: number | null;
  reporterName: string; phone: string | null; status: 'active' | 'cancelled'; createdAt: string; updatedAt: string | null;
};
/** The reporter's view: every alerted hospital with its answer. */
export type MassIncident = MassBase & { hospitals: { hospitalId: string; name: Localized; reply: MassReply | null }[] };
/** One front desk's view: only its own answer. */
export type DeskMassIncident = MassBase & { hospitalCount: number; reply: MassReply | null };

export type MassReport = {
  type: MassType; victims: MassVictims; place?: string; lat?: number; lng?: number; hospitalIds: string[];
};

const MASS = '/v1/emergency/mass';
const isMassIncident = (value: unknown): value is MassIncident => isRecord(value) && typeof value.id === 'string' && Array.isArray(value.hospitals);
const isDeskMassIncident = (value: unknown): value is DeskMassIncident => isRecord(value) && typeof value.id === 'string';

/** Sends the report to the hospitals' front desks. While one is still open (1 hour) this updates it instead. */
export function postMassIncident(report: MassReport): Promise<MassIncident> {
  return request(MASS, { method: 'POST', body: JSON.stringify(report) }, isMassIncident);
}

export function fetchMassIncident(id: string): Promise<MassIncident> {
  return request(`${MASS}/${enc(id)}`, { method: 'GET' }, isMassIncident);
}

/** The reporter: it was a false alarm. */
export function cancelMassIncident(id: string): Promise<MassIncident> {
  return request(`${MASS}/${enc(id)}/cancel`, { method: 'POST' }, isMassIncident);
}

/** Front desk: reports sent to this hospital in the last 12 hours. */
export function fetchDeskMassIncidents(): Promise<DeskMassIncident[]> {
  return request(MASS, { method: 'GET' }, (value): value is DeskMassIncident[] => Array.isArray(value));
}

export function replyMassIncident(id: string, reply: { beds: number; ambulances: number }): Promise<DeskMassIncident> {
  return request(`${MASS}/${enc(id)}/reply`, { method: 'POST', body: JSON.stringify(reply) }, isDeskMassIncident);
}
