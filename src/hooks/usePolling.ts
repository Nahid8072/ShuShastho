import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueue } from '../context/QueueContext';
import { fetchDoctors, fetchEmergencyAlerts, isBackendConfigured, isDemoMode, type EmergencyAlert } from '../services/api';
import { subscribeRetry } from '../services/connection';
import { doctors as demoDoctors, type DemoDoctor } from '../services/mock';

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

/** Polls GET /v1/queue/{doctorId} every 3 s while the screen is focused (no-op in demo mode). */
export function useQueuePoll() {
  const { refresh } = useQueue();
  usePoll(refresh);
}

/**
 * Doctors from GET /v1/doctors. In demo mode the demo list shows while loading and stays when the backend fails;
 * otherwise the list is empty until the server answers, and a failure leaves it empty (the banner shows).
 */
export function useDoctors(): DemoDoctor[] {
  const [list, setList] = useState<DemoDoctor[]>(() => (isDemoMode() ? demoDoctors : []));
  useEffect(() => {
    if (!isBackendConfigured()) return;
    let active = true;
    const load = () => {
      fetchDoctors()
        .then((result) => {
          if (!active) return;
          if (result.length > 0) {
            // Overlay what the server knows (fee, rating, ...) on the catalog; ignore doctors it has but the catalog
            // lacks. (Showing server-only doctors is a later step, see docs/MOCK_AUDIT.md.)
            setList(demoDoctors.map((doctor) => ({ ...doctor, ...(result.find((r) => r.id === doctor.id) ?? {}) })));
          }
        })
        .catch(() => {
          if (active && !isDemoMode()) setList([]);
        });
    };
    load();
    const unsubscribe = subscribeRetry(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);
  return list;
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
