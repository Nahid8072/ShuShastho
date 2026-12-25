import type { TranslationKey } from '../constants/i18n';
import { apiErrorText } from '../utils/apiError';
import { ApiError, apiRequest, isBackendConfigured, isRecord } from './api';
import { demoPrescriptions, reviseDemoPrescription, subscribeCare, type Prescription, type RxItemInput } from './care';
import { hasDemoRedFlag, type Localized } from './mock';

/**
 * After the visit: the consultation history of a patient or doctor, sharing the prescription, and their chat.
 * - Backend: backend/app/followup.py. The server decides what the doctor may see: `prescription` is null for the
 *   doctor until the patient shares it.
 * - No backend (pure demo): an in-memory chat about the demo prescription. One device plays both roles, so the
 *   demo doctor sees what the demo patient wrote after switching accounts.
 */

export type ChatSide = 'patient' | 'doctor';

export type ChatMessage = {
  id: string;
  from: ChatSide;
  /** text = a written message; the others are events shown in the middle of the chat. */
  kind: 'text' | 'shared' | 'unshared' | 'rx_updated';
  text: string;
  redFlag: 'emergency' | 'urgent' | null;
  createdAt: string;
};

export type Consultation = {
  /** The appointment id: one chat per visit. */
  id: string;
  date: string;
  serial: number | null;
  doctorId: string;
  hospitalId: string;
  patientName: Localized;
  diagnosis: Localized;
  hasPrescription: boolean;
  shared: boolean;
  prescription: Prescription | null;
  /** False for a walk-in without an account in the app. */
  canChat: boolean;
  /** The patient has started the chat (the doctor can only reply). */
  open: boolean;
  unread: number;
  lastMessage: ChatMessage | null;
  version: number;
};

export type ConsultationChat = Consultation & {
  /** The latest messages; `messageCount` counts all of them. */
  messages: ChatMessage[];
  messageCount: number;
  /** How many messages the other person has seen. */
  readByOther: number;
};

/** The server holds a request this long while nothing is new (long polling). */
const WAIT_S = 20;
const WAIT_TIMEOUT_MS = 40_000;

const enc = encodeURIComponent;
const isChat = (v: unknown): v is ConsultationChat => isRecord(v) && typeof v.id === 'string' && Array.isArray(v.messages);
const isList = (v: unknown): v is Consultation[] => Array.isArray(v);
const post = (body: unknown, method = 'POST'): RequestInit => ({ method, body: JSON.stringify(body) });

/* ------------------------------ demo (no backend) ------------------------------ */

type DemoChat = { shared: boolean; version: number; messages: ChatMessage[]; read: Record<ChatSide, number> };
const demoChats = new Map<string, DemoChat>();
const demoListeners = new Set<() => void>();

// A new prescription for the same demo visit starts a new chat.
const demoKey = (rx: Prescription) => `${rx.appointmentId}|${rx.createdAt}`;

function demoChat(rx: Prescription): DemoChat {
  return demoChats.get(demoKey(rx)) ?? { shared: false, version: 0, messages: [], read: { patient: 0, doctor: 0 } };
}

function demoVisit(id: string): Prescription {
  const rx = demoPrescriptions().find((p) => p.appointmentId === id);
  if (!rx) throw new ApiError('Consultation not found', 'http', 404, 'not_found');
  return rx;
}

function demoOut(rx: Prescription, side: ChatSide): ConsultationChat {
  const chat = demoChat(rx);
  return {
    id: rx.appointmentId, date: rx.date, serial: null, doctorId: rx.doctorId, hospitalId: rx.hospitalId,
    patientName: rx.patientName, diagnosis: rx.diagnosis, hasPrescription: true, shared: chat.shared,
    prescription: side === 'patient' || chat.shared ? rx : null, canChat: true, open: chat.messages.length > 0,
    unread: chat.messages.slice(chat.read[side]).filter((m) => m.from !== side).length,
    lastMessage: chat.messages[chat.messages.length - 1] ?? null, version: chat.version,
    messages: chat.messages, messageCount: chat.messages.length,
    readByOther: chat.read[side === 'patient' ? 'doctor' : 'patient'],
  };
}

function demoSave(rx: Prescription, change: Partial<DemoChat>) {
  const chat = demoChat(rx);
  demoChats.set(demoKey(rx), { ...chat, ...change, version: chat.version + 1 });
  demoListeners.forEach((listener) => listener());
}

function demoAdd(rx: Prescription, from: ChatSide, kind: ChatMessage['kind'], text = '', change: Partial<DemoChat> = {}, id = newMessageId()) {
  const redFlag = from === 'patient' && hasDemoRedFlag(text) ? 'emergency' as const : null;
  const message: ChatMessage = { id, from, kind, text, redFlag, createdAt: new Date().toISOString() };
  demoSave(rx, { ...change, messages: [...demoChat(rx).messages, message] });
}

/** Pure demo: called after every change of the chat or the prescription. */
export function subscribeDemoChats(listener: () => void) {
  demoListeners.add(listener);
  const offCare = subscribeCare(listener);
  return () => {
    demoListeners.delete(listener);
    offCare();
  };
}

/* ------------------------------------ calls ------------------------------------ */

/** Sent with each message, so a retry after a lost answer is not posted twice. */
export function newMessageId() {
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** The signed-in patient's or doctor's finished visits, newest first. `side` is only used in demo mode. */
export async function fetchConsultations(side: ChatSide): Promise<Consultation[]> {
  if (!isBackendConfigured()) return demoPrescriptions().map((rx) => demoOut(rx, side));
  return apiRequest('/v1/consultations/mine', { method: 'GET' }, isList);
}

/** Messages the user has not seen, and the chats they are in (newest first). */
export async function fetchUnreadChats(side: ChatSide): Promise<{ count: number; ids: string[] }> {
  if (!isBackendConfigured()) {
    const waiting = demoPrescriptions().map((rx) => demoOut(rx, side)).filter((c) => c.unread > 0);
    return { count: waiting.reduce((sum, c) => sum + c.unread, 0), ids: waiting.map((c) => c.id) };
  }
  return apiRequest('/v1/consultations/unread', { method: 'GET' },
    (v): v is { count: number; ids: string[] } => isRecord(v) && typeof v.count === 'number' && Array.isArray(v.ids));
}

/** One visit with its chat. With `since` the server answers when the version changes (or after WAIT_S seconds). */
export async function fetchConsultation(id: string, side: ChatSide, since?: number): Promise<ConsultationChat> {
  if (!isBackendConfigured()) return demoOut(demoVisit(id), side);
  const query = since === undefined ? '' : `?since=${since}&wait=${WAIT_S}`;
  return apiRequest(`/v1/consultations/${enc(id)}${query}`, { method: 'GET' }, isChat, { timeoutMs: WAIT_TIMEOUT_MS });
}

export async function sendChatMessage(id: string, side: ChatSide, messageId: string, text: string): Promise<ConsultationChat> {
  if (!isBackendConfigured()) {
    demoAdd(demoVisit(id), side, 'text', text.trim(), {}, messageId);
    return demoOut(demoVisit(id), side);
  }
  return apiRequest(`/v1/consultations/${enc(id)}/messages`, post({ id: messageId, text: text.trim() }), isChat);
}

/** The patient lets the doctor see and update this prescription, or stops it. */
export async function sharePrescription(id: string, shared: boolean): Promise<ConsultationChat> {
  if (!isBackendConfigured()) {
    const rx = demoVisit(id);
    if (demoChat(rx).shared !== shared) demoAdd(rx, 'patient', shared ? 'shared' : 'unshared', '', { shared });
    return demoOut(rx, 'patient');
  }
  return apiRequest(`/v1/consultations/${enc(id)}/share`, post({ shared }), isChat);
}

/** The user has seen the first `count` messages. */
export async function markChatRead(id: string, side: ChatSide, count: number): Promise<void> {
  if (!isBackendConfigured()) {
    const rx = demoVisit(id);
    const { read } = demoChat(rx);
    if (count > read[side]) demoSave(rx, { read: { ...read, [side]: count } });
    return;
  }
  await apiRequest(`/v1/consultations/${enc(id)}/read`, post({ count }), isRecord);
}

/** The doctor updates the prescription the patient shared. The server keeps the earlier version. */
export async function updateSharedPrescription(
  id: string,
  version: number,
  input: { diagnosis: string; items: RxItemInput[]; tests: string[]; followUpDays: number | null },
): Promise<ConsultationChat> {
  if (!isBackendConfigured()) {
    const rx = demoVisit(id);
    if (!demoChat(rx).shared) throw new ApiError('The patient has not shared this prescription with you', 'http', 403, 'not_shared');
    reviseDemoPrescription(rx, input);
    demoAdd(demoVisit(id), 'doctor', 'rx_updated');
    return demoOut(demoVisit(id), 'doctor');
  }
  return apiRequest(`/v1/consultations/${enc(id)}/prescription`, post({ version, ...input }, 'PUT'), isChat);
}

const ERROR_KEYS: Record<string, TranslationKey> = {
  not_shared: 'ccErrNotShared',
  prescription_changed: 'ccErrChanged',
  chat_not_open: 'ccErrNotOpen',
  rate_limited: 'ccErrTooFast',
};

/** Why a chat call failed, in the user's language. */
export function chatErrorText(error: unknown, t: (key: TranslationKey) => string): string {
  const key = error instanceof ApiError && error.code ? ERROR_KEYS[error.code] : undefined;
  return key ? t(key) : apiErrorText(error, t);
}
