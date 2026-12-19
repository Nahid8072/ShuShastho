import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Role } from './AuthContext';
import { fetchQueue, fetchWorkplace, isBackendConfigured, isDemoMode, type QueueResponse } from '../services/api';
import { getMyAppointments, subscribeAppointments, type Appointment } from '../services/data';
import { DEMO } from '../services/mock';
import { toIsoDate } from '../utils/format';

type QueueState = {
  /** Doctor whose queue is shown ('' = none: the patient has no upcoming booking / staff without a doctor). */
  doctorId: string;
  /** Patient: their serial in that queue (0 = none). */
  serial: number;
  /** Patient: day of the tracked booking (YYYY-MM-DD); staff: today. */
  date: string;
  /** Patient: booked time, 24h "HH:mm" ('' when unknown). */
  time: string;
  nowServing: number;
  /** Bumped on every (re)booking so the timer restarts. */
  version: number;
  /** Once a doctor calls patients themselves, the demo auto-advance timer stops. */
  manual: boolean;
};

type QueueContextValue = QueueState & {
  /** Latest queue from the backend, or null in demo mode / until it has loaded. */
  remote: QueueResponse | null;
  /**
   * Why the last load of the queue (or the staff member's workplace) failed, or null. Screens show it with a
   * Retry button; the last list that did load stays visible meanwhile and is never replaced by demo data.
   */
  loadError: unknown;
  /** People between "now serving" and the patient. */
  ahead: number;
  /** True once the patient's serial is being served. */
  isMyTurn: boolean;
  /** Patient: the tracked booking is on a later day, so its queue has not started (no "now serving" yet). */
  notStarted: boolean;
  estimatedMinutes: number;
  /** Extra minutes because urgent patients are seen first (0 = none). The serial itself never changes. */
  delayMinutes: number;
  /** Staff: the doctors whose queue they can open (a doctor: themself; front desk / admin: their hospital). */
  staffDoctorIds: string[];
  /** Staff: their hospital (from the server), when known. */
  staffHospitalId: string | null;
  /** Staff: switch to another doctor's queue. */
  selectDoctor: (doctorId: string) => void;
  /** Patient: follow this booking in the live queue. */
  bookSerial: (input: { doctorId: string; serial: number; date?: string; time?: string }) => void;
  /** Doctor calls a specific serial: "now serving" jumps to it and the demo timer stops (demo mode). */
  callNext: (serial: number) => void;
  /**
   * Fetches GET /v1/queue/{doctorId}?date=. On failure, demo mode (EXPO_PUBLIC_DEMO_MODE) switches to the demo
   * timer; otherwise the last server queue stays and the connection banner shows. No-op without a backend.
   */
  refresh: () => void;
  /** Use a queue the backend just returned from an action (check-in, no-show, call-next). */
  applyRemote: (queue: QueueResponse) => void;
};

const QueueContext = createContext<QueueContextValue | null>(null);

const STAFF_ROLES: readonly Role[] = ['doctor', 'receptionist', 'hospitalAdmin'];

function initialState(): QueueState {
  const today = toIsoDate(new Date());
  // Demo mode starts on the demo story (Dr. Karim, #17, now serving #12); otherwise on nothing until the
  // patient's bookings (or the staff member's workplace) have loaded from the server.
  return isDemoMode()
    ? { doctorId: DEMO.doctorId, serial: DEMO.serial, date: today, time: DEMO.visitTime24, nowServing: DEMO.startServing, version: 0, manual: false }
    : { doctorId: '', serial: 0, date: today, time: '', nowServing: 0, version: 0, manual: false };
}

/** The booking the live queue should follow: the current one if still upcoming, else the soonest upcoming. */
function pickTracked(list: Appointment[], current: { doctorId: string; serial: number; date: string }): Appointment | undefined {
  const today = toIsoDate(new Date());
  const upcoming = list
    .filter((a) => a.status !== 'cancelled' && a.date >= today)
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
  // Doctor + serial + day: the same serial can exist with the same doctor on two days.
  return upcoming.find((a) => a.doctorId === current.doctorId && a.serial === current.serial && a.date === current.date) ?? upcoming[0];
}

/**
 * Live queue for the signed-in user (the provider is re-created on every login / role switch).
 * - Patient: follows their own upcoming booking from the server; polls GET /v1/queue/{doctorId}?date=.
 * - Doctor / front desk / hospital admin: the queue of their own doctor(s) from GET /v1/users/me/workplace.
 * - Demo mode only: the demo timer advances "now serving" every few seconds until it reaches the serial.
 */
export function QueueProvider({ role, children }: React.PropsWithChildren<{ role?: Role }>) {
  const [state, setState] = useState<QueueState>(initialState);
  const [remote, setRemote] = useState<QueueResponse | null>(null);
  const [staffDoctorIds, setStaffDoctorIds] = useState<string[]>([]);
  const [staffHospitalId, setStaffHospitalId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  // Staff: bumped to load the workplace again (Retry after it failed).
  const [workplaceTry, setWorkplaceTry] = useState(0);
  const [workplaceReady, setWorkplaceReady] = useState(false);
  // A booking for a later day: that day's queue has not started, so nobody is "being served" in it yet.
  const notStarted = state.serial > 0 && state.date > toIsoDate(new Date());
  const nowServing = notStarted ? 0 : remote ? remote.nowServing : state.nowServing;
  // The demo timer only runs in demo mode (and only on the booking's own day); with a live backend
  // "now serving" comes from the server alone.
  const finished = notStarted || nowServing >= state.serial || state.manual || remote !== null || !isDemoMode();
  const { doctorId, date } = state;
  const isStaff = role !== undefined && STAFF_ROLES.includes(role);
  // Polls run every 3 s but one request can take up to 20 s (+ a retry): never stack them.
  const inFlight = useRef(false);
  // What the queue follows right now, for async callbacks (updated after each render).
  const watched = useRef({ doctorId, date, serial: state.serial });
  useEffect(() => {
    watched.current = { doctorId, date, serial: state.serial };
  }, [doctorId, date, state.serial]);

  useEffect(() => {
    if (finished) return;
    const timer = setInterval(() => {
      setState((current) =>
        current.nowServing >= current.serial ? current : { ...current, nowServing: current.nowServing + 1 },
      );
    }, DEMO.queueAdvanceMs);
    return () => clearInterval(timer);
  }, [finished, state.version]);

  const bookSerial = useCallback(
    ({ doctorId: id, serial, date: day, time }: { doctorId: string; serial: number; date?: string; time?: string }) => {
      const gap = DEMO.serial - DEMO.startServing;
      setRemote(null);
      setState((current) => ({
        doctorId: id,
        serial,
        date: day ?? toIsoDate(new Date()),
        time: time ?? '',
        nowServing: isDemoMode() ? Math.max(0, serial - gap) : 0,
        version: current.version + 1,
        manual: false,
      }));
    },
    [],
  );

  // Patient: follow their own booking (reloaded after every booking / cancellation).
  useEffect(() => {
    if (role !== 'patient') return;
    let active = true;
    const load = () => {
      getMyAppointments()
        .then((list) => {
          if (!active) return;
          const current = watched.current;
          const next = pickTracked(list, current);
          if (!next) {
            // No upcoming booking: show nothing rather than someone else's serial.
            setRemote(null);
            setState((s) => ({ ...s, doctorId: '', serial: 0, time: '', nowServing: 0, version: s.version + 1 }));
          } else if (next.doctorId === current.doctorId && next.serial === current.serial && next.date === current.date) {
            setState((s) => (s.time === next.time ? s : { ...s, time: next.time }));
          } else {
            bookSerial({ doctorId: next.doctorId, serial: next.serial, date: next.date, time: next.time });
          }
        })
        .catch(() => undefined); // the screens show the error; the queue keeps what it had
    };
    load();
    const unsubscribe = subscribeAppointments(load);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [role, bookSerial]);

  // Staff: the doctors they work with (GET /v1/users/me/workplace).
  useEffect(() => {
    if (!isStaff || !isBackendConfigured()) return;
    let active = true;
    fetchWorkplace()
      .then((workplace) => {
        if (!active) return;
        setWorkplaceReady(true);
        setLoadError(null);
        setStaffDoctorIds(workplace.doctorIds);
        setStaffHospitalId(workplace.hospitalId);
        setRemote(null);
        setState((current) => ({
          ...current,
          doctorId: workplace.doctorIds.includes(current.doctorId) ? current.doctorId : workplace.doctorIds[0] ?? '',
          date: toIsoDate(new Date()),
          serial: 0,
        }));
      })
      .catch((error) => {
        // Demo mode keeps the demo doctor; otherwise the screen shows the error with Retry.
        if (active && !isDemoMode()) setLoadError(error);
      });
    return () => {
      active = false;
    };
  }, [isStaff, workplaceTry]);

  const selectDoctor = useCallback((id: string) => {
    setRemote(null);
    setState((current) => ({ ...current, doctorId: id, nowServing: 0, manual: false }));
  }, []);

  const refresh = useCallback(() => {
    if (!isBackendConfigured()) return;
    // Staff whose workplace did not load yet: load that first (it decides which doctor's queue to read).
    if (isStaff && !workplaceReady) {
      setWorkplaceTry((n) => n + 1);
      return;
    }
    if (!doctorId || inFlight.current) return;
    inFlight.current = true;
    fetchQueue(doctorId, isStaff ? undefined : date)
      .then((queue) => {
        // Ignore an answer for a doctor/day we have switched away from meanwhile.
        if (queue.doctorId === watched.current.doctorId) {
          setRemote(queue);
          setLoadError(null);
        }
      })
      .catch((error) => {
        if (isDemoMode()) setRemote(null);
        else setLoadError(error);
      })
      .finally(() => {
        inFlight.current = false;
      });
  }, [doctorId, date, isStaff, workplaceReady]);

  const applyRemote = useCallback((queue: QueueResponse) => {
    if (queue.doctorId === watched.current.doctorId) {
      setRemote(queue);
      setLoadError(null);
    }
  }, []);

  const callNext = useCallback((serial: number) => {
    setState((current) => ({ ...current, nowServing: serial, manual: true }));
  }, []);

  const value = useMemo<QueueContextValue>(() => {
    const remaining = Math.max(0, state.serial - nowServing);
    // With a backend the patient's own row carries the server's calling order (urgent patients first), so the
    // place in line and the wait come from there; serial arithmetic is only the demo-mode fallback.
    const mine = state.serial > 0 ? remote?.items.find((item) => item.serialNumber === state.serial) : undefined;
    const fromServer = mine !== undefined && typeof mine.ahead === 'number';
    // Serial arithmetic (and the demo timing) only in demo mode; with a backend, nothing until the server answered.
    const demo = isDemoMode();
    if (notStarted) {
      return {
        ...state, nowServing: 0, remote, loadError, notStarted,
        ahead: 0, isMyTurn: false, estimatedMinutes: 0, delayMinutes: 0,
        staffDoctorIds, staffHospitalId, selectDoctor, bookSerial, callNext, refresh, applyRemote,
      };
    }
    return {
      ...state,
      nowServing,
      remote,
      loadError,
      notStarted,
      ahead: fromServer ? mine.ahead ?? 0 : demo ? Math.max(0, remaining - 1) : 0,
      isMyTurn: fromServer ? mine.status === 'serving' || mine.status === 'done' : demo && state.serial > 0 && remaining === 0,
      estimatedMinutes: fromServer ? mine.estimatedMinutes ?? 0 : demo ? remaining * DEMO.minutesPerPatient : 0,
      delayMinutes: fromServer ? mine.delayMinutes ?? 0 : 0,
      staffDoctorIds,
      staffHospitalId,
      selectDoctor,
      bookSerial,
      callNext,
      refresh,
      applyRemote,
    };
  }, [state, nowServing, notStarted, remote, loadError, staffDoctorIds, staffHospitalId, selectDoctor, bookSerial, callNext, refresh, applyRemote]);

  return <QueueContext.Provider value={value}>{children}</QueueContext.Provider>;
}

export function useQueue() {
  const context = useContext(QueueContext);
  if (!context) {
    throw new Error('useQueue must be used within QueueProvider');
  }
  return context;
}
