import type { Language } from '../constants/i18n';
import { apiRequest, isRecord, type RiskLevel } from './api';

/** One agent turn can take several model + tool calls; the server gives it up to 40 s. */
const AGENT_TIMEOUT_MS = 45_000;

/** A tool result the app shows as a card (doctor list, slots, serial, beds, prescription ...). */
export type AgentCard = { type: string; route?: string } & Record<string, unknown>;

/** A change the agent prepared; nothing happens until the user confirms it. */
export type AgentAction = {
  id: string;
  tool: string;
  summary: { en: string; bn: string };
  card?: AgentCard | null;
  status: string;
  expiresAt: string;
};

export type AgentReply = {
  conversationId: string;
  reply: string;
  agent: true;
  cards: AgentCard[];
  actions: AgentAction[];
  riskLevel?: RiskLevel;
  requiresUrgentCare?: boolean;
  emergencyNumber?: string;
  crisisLine?: string;
};

export type AgentConfirmResult = {
  ok: boolean;
  repeat?: boolean;
  card?: AgentCard | null;
  message?: { en: string; bn: string };
};

const isCard = (value: unknown): value is AgentCard => isRecord(value) && typeof value.type === 'string';
const isAction = (value: unknown): value is AgentAction =>
  isRecord(value) && typeof value.id === 'string' && typeof value.tool === 'string' && isRecord(value.summary);

function isAgentReply(value: unknown): value is AgentReply {
  return isRecord(value) && value.agent === true && typeof value.conversationId === 'string'
    && typeof value.reply === 'string' && Array.isArray(value.cards) && value.cards.every(isCard)
    && Array.isArray(value.actions) && value.actions.every(isAction);
}

const isConfirm = (value: unknown): value is AgentConfirmResult => isRecord(value) && value.ok === true;

/** POST /v1/agent/messages: the agent answers and may prepare actions (signed-in users only). */
export function sendAgentMessage(input: { conversationId: string; message: string; language: Language }) {
  return apiRequest('/v1/agent/messages', { method: 'POST', body: JSON.stringify(input) }, isAgentReply,
    { timeoutMs: AGENT_TIMEOUT_MS });
}

/** POST /v1/agent/confirm/{id}: runs a prepared action. A second tap returns the first result. */
export function confirmAgentAction(id: string) {
  return apiRequest(`/v1/agent/confirm/${encodeURIComponent(id)}`, { method: 'POST' }, isConfirm,
    { timeoutMs: AGENT_TIMEOUT_MS });
}

/** POST /v1/agent/cancel/{id}: drops a prepared action. */
export function cancelAgentAction(id: string) {
  return apiRequest(`/v1/agent/cancel/${encodeURIComponent(id)}`, { method: 'POST' },
    (value): value is { ok: true } => isRecord(value) && value.ok === true);
}
