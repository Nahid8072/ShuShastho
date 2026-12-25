import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ApiError, isBackendConfigured } from '../services/api';
import { subscribeRetry } from '../services/connection';
import {
  fetchConsultation,
  fetchUnreadChats,
  subscribeDemoChats,
  type ChatSide,
  type ConsultationChat,
} from '../services/consultations';
import { usePoll } from './usePolling';

const RETRY_MS = 3000;
/** Between two requests, so a server that never holds them back is not flooded. */
const PAUSE_MS = 300;
const UNREAD_POLL_MS = 15_000;

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * One visit's chat, live while the screen is focused: the server answers as soon as the other person writes,
 * shares or updates (long polling). Demo mode: follows the chat on this device.
 */
export function useConsultationChat(id: string, side: ChatSide) {
  const [chat, setChat] = useState<ConsultationChat | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      const show = (next: ConsultationChat) => {
        setChat(next);
        setError(null);
      };

      if (!isBackendConfigured()) {
        const load = () => { fetchConsultation(id, side).then((next) => active && show(next), (e) => active && setError(e)); };
        load();
        const off = subscribeDemoChats(load);
        return () => {
          active = false;
          off();
        };
      }

      const follow = async () => {
        let version: number | undefined;
        while (active) {
          try {
            const next = await fetchConsultation(id, side, version);
            if (!active) return;
            if (next.version !== version) show(next);
            else setError(null);
            version = next.version;
            await sleep(PAUSE_MS);
          } catch (e) {
            if (!active) return;
            setError(e);
            // A real answer (not yours, signed out) will not change by asking again.
            if (e instanceof ApiError && !e.transient) return;
            await sleep(RETRY_MS);
          }
        }
      };
      void follow();
      const off = subscribeRetry(retry);
      return () => {
        active = false;
        off();
      };
      // `attempt` restarts the loop (Retry).
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id, side, attempt, retry]),
  );

  return { chat, setChat, error, retry };
}

const NONE = { count: 0, ids: [] as string[] };

/** New messages waiting for this user (badge / notice), checked every 15 s while the screen is focused. */
export function useUnreadChats(side: ChatSide) {
  const [unread, setUnread] = useState(NONE);
  const load = useCallback(() => {
    // A failure keeps the last number; the connection banner covers network problems.
    fetchUnreadChats(side).then(setUnread).catch(() => undefined);
  }, [side]);
  usePoll(load, UNREAD_POLL_MS);
  return unread;
}
