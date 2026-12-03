import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { fetchQueue, isBackendConfigured, isDemoMode, type QueueResponse } from '../services/api';
import { DEMO } from '../services/mock';

type QueueState = {
  doctorId: string;
  serial: number;
  nowServing: number;
  /** Bumped on every (re)booking so the timer restarts. */
  version: number;
  /** Once a doctor calls patients themselves, the demo auto-advance timer stops. */
  manual: boolean;
};

type QueueContextValue = QueueState & {
  /** Latest queue from the backend, or null in demo mode / while the backend is unreachable. */
  remote: QueueResponse | null;
  /** People between "now serving" and the patient. */
  ahead: number;
  /** True once the patient's serial is being served. */
  isMyTurn: boolean;
  estimatedMinutes: number;
  bookSerial: (input: { doctorId: string; serial: number }) => void;
  /** Doctor calls a specific serial: "now serving" jumps to it and the demo timer stops (demo mode). */
  callNext: (serial: number) => void;
  /**
   * Fetches GET /v1/queue/{doctorId}. On failure, demo mode (EXPO_PUBLIC_DEMO_MODE) switches to the demo timer;
   * otherwise the last server queue stays and the connection banner shows. No-op without a backend.
   */
  refresh: () => void;
  /** Use a queue the backend just returned from an action (check-in, no-show, call-next). */
  applyRemote: (queue: QueueResponse) => void;
};

const QueueContext = createContext<QueueContextValue | null>(null);

const initialState: QueueState = {
  doctorId: DEMO.doctorId,
  serial: DEMO.serial,
  nowServing: DEMO.startServing,
  version: 0,
  manual: false,
};

/**
 * Live queue. With a backend, screens poll GET /v1/queue/{doctorId} every 3 s (see usePoll) and "now serving"
 * comes from the server. Without one, or when it is unreachable, the demo timer advances "now serving"
 * every few seconds until it reaches the patient's serial.
 */
export function QueueProvider({ children }: React.PropsWithChildren) {
  const [state, setState] = useState<QueueState>(initialState);
  const [remote, setRemote] = useState<QueueResponse | null>(null);
  const nowServing = remote ? remote.nowServing : state.nowServing;
  // The demo timer only runs in demo mode; with a live backend "now serving" comes from the server alone.
  const finished = nowServing >= state.serial || state.manual || remote !== null || !isDemoMode();
  const { doctorId } = state;
  // Polls run every 3 s but one request can take up to 20 s (+ a retry): never stack them.
  const inFlight = useRef(false);

  useEffect(() => {
    if (finished) return;
    const timer = setInterval(() => {
      setState((current) =>
        current.nowServing >= current.serial ? current : { ...current, nowServing: current.nowServing + 1 },
      );
    }, DEMO.queueAdvanceMs);
    return () => clearInterval(timer);
  }, [finished, state.version]);

  const refresh = useCallback(() => {
    if (!isBackendConfigured() || inFlight.current) return;
    inFlight.current = true;
    fetchQueue(doctorId)
      .then(setRemote)
      .catch(() => {
        if (isDemoMode()) setRemote(null);
      })
      .finally(() => {
        inFlight.current = false;
      });
  }, [doctorId]);

  const applyRemote = useCallback((queue: QueueResponse) => {
    setRemote(queue);
  }, []);

  const bookSerial = useCallback(({ doctorId: id, serial }: { doctorId: string; serial: number }) => {
    const gap = DEMO.serial - DEMO.startServing;
    setRemote(null);
    setState((current) => ({
      doctorId: id,
      serial,
      nowServing: Math.max(0, serial - gap),
      version: current.version + 1,
      manual: false,
    }));
  }, []);

  const callNext = useCallback((serial: number) => {
    setState((current) => ({ ...current, nowServing: serial, manual: true }));
  }, []);

  const value = useMemo<QueueContextValue>(() => {
    const remaining = Math.max(0, state.serial - nowServing);
    return {
      ...state,
      nowServing,
      remote,
      ahead: Math.max(0, remaining - 1),
      isMyTurn: remaining === 0,
      estimatedMinutes: remaining * DEMO.minutesPerPatient,
      bookSerial,
      callNext,
      refresh,
      applyRemote,
    };
  }, [state, nowServing, remote, bookSerial, callNext, refresh, applyRemote]);

  return <QueueContext.Provider value={value}>{children}</QueueContext.Provider>;
}

export function useQueue() {
  const context = useContext(QueueContext);
  if (!context) {
    throw new Error('useQueue must be used within QueueProvider');
  }
  return context;
}
