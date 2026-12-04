import AsyncStorage from '@react-native-async-storage/async-storage';
import { ChatMessageRecord, deleteChatOnServer, getChat, listChats } from './api';

/**
 * Past AI chats ("Past chats" on the assistant screen).
 * - Signed in with a backend: kept on the server under the account, so the same chats appear on every
 *   device the person logs in on (the backend saves each message itself; nothing to upload here).
 * - Otherwise (demo mode, no backend): kept on this device only, separately for each account.
 */
export type PastChat = { id: string; title: string; updatedAt: number };
type LocalChat<M> = PastChat & { messages: M[] };

const MAX_LOCAL_CHATS = 30;
const storageKey = (owner: string) => `shushastho.chats.${owner}`;

async function loadLocal<M>(owner: string): Promise<LocalChat<M>[]> {
  try {
    const raw = await AsyncStorage.getItem(storageKey(owner));
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? (list as LocalChat<M>[]) : [];
  } catch {
    return [];
  }
}

export async function listPastChats(owner: string, onServer: boolean): Promise<PastChat[]> {
  if (onServer) {
    return (await listChats()).map((chat) => ({ id: chat.id, title: chat.title, updatedAt: Date.parse(chat.updatedAt) || 0 }));
  }
  return (await loadLocal(owner)).map(({ id, title, updatedAt }) => ({ id, title, updatedAt }));
}

export async function openPastChat<M>(
  owner: string,
  onServer: boolean,
  id: string,
  fromServer: (message: ChatMessageRecord, index: number) => M,
): Promise<M[]> {
  if (onServer) return (await getChat(id)).messages.map(fromServer);
  return (await loadLocal<M>(owner)).find((chat) => chat.id === id)?.messages ?? [];
}

export async function removePastChat(owner: string, onServer: boolean, id: string): Promise<void> {
  if (onServer) {
    await deleteChatOnServer(id);
    return;
  }
  const rest = (await loadLocal(owner)).filter((chat) => chat.id !== id);
  await AsyncStorage.setItem(storageKey(owner), JSON.stringify(rest));
}

/** Demo mode only: keep the chat on this device (the server keeps its own copy when there is a backend). */
export async function saveLocalChat<M>(owner: string, chat: LocalChat<M>): Promise<void> {
  const others = (await loadLocal<M>(owner)).filter((item) => item.id !== chat.id);
  await AsyncStorage.setItem(storageKey(owner), JSON.stringify([chat, ...others].slice(0, MAX_LOCAL_CHATS)));
}

/** A fresh id for each new chat, so a new chat never continues an old conversation on the backend. */
export function newConversationId(): string {
  return `triage-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
