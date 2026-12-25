import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueue } from '../context/QueueContext';
import { fetchEmergencyAlerts, isBackendConfigured, type EmergencyAlert } from '../services/api';
import { useCatalog } from '../services/catalog';
import { subscribeRetry } from '../services/connection';
import type { DemoDoctor } from '../services/mock';

export const POLL_MS = 3000;

/** Runs `task` now, then every `ms` while the screen is focused, and again when Retry is pressed in the banner. */
export function usePoll(task: () => void, ms: number = POLL_MS) {
  const saved = useRef(task);
  useEffect(() => {
    saved.current = task;
  }, [task]);
  useFocusEffect(
    useCallback(() => {
      saved.current();
      const timer = setInterval(() => saved.current(), ms);
      const unsubscribe = subscribeRetry(() => saved.current());
      return () => {
        clearInterval(timer);
        unsubscribe();
      };
    }, [ms]),
  );
}

/**
 * Polls GET /v1/queue/{doctorId} while the screen is focused (no-op without a backend): every 3 s for the
 * patient's live queue, every STAFF_QUEUE_POLL_MS (15 s) on the staff screens. Retry in the banner reloads too.
 */
export function useQueuePoll(ms: number = POLL_MS) {
  const { refresh, doctorId } = useQueue();
  usePoll(refresh, ms);
  // Another doctor picked (or the staff member's doctor just became known): load that queue now, not at the next poll.
  useEffect(() => {
    if (doctorId) refresh();
  }, [doctorId, refresh]);
}

/**
 * Every doctor in the catalog (GET /v1/doctors; doctors who signed up included). Demo mode: the mock list.
 * Empty while loading or when the backend fails (the connection banner shows; Retry reloads it).
 */
export function useDoctors(): DemoDoctor[] {
  return useCatalog().doctors;
}

/** Emergency alerts (newest first), polled every 3 s. Empty when the backend is not reachable. */
export function useEmergencyAlerts() {
  const [alerts, setAlerts] = useState<EmergencyAlert[]>([]);
  const inFlight = useRef(false);
  const refresh = useCallback(() => {
    if (!isBackendConfigured() || inFlight.current) return;
    inFlight.current = true;
    // A failure keeps the last list; the API client turns the connection banner on for network problems.
    fetchEmergencyAlerts()
      .then(setAlerts)
      .catch(() => undefined)
      .finally(() => {
        inFlight.current = false;
      });
  }, []);
  usePoll(refresh);
  return { alerts, refresh };
}
