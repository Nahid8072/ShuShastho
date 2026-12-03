import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  callNextPatient,
  checkInAppointment,
  clearUrgent as clearUrgentApi,
  isBackendConfigured,
  isDemoMode,
  markNoShow,
  restoreAppointment,
  setUrgent as setUrgentApi,
  type PaymentInfo,
  type QueueItem,
  type QueueResponse,
  type UrgentReason,
} from '../services/api';
import { getMyAppointments, subscribeAppointments, type Appointment } from '../services/data';
import { addWalkIn as addWalkInApi } from '../services/care';
import { catalogDoctor } from '../services/catalog';
import { DEMO, DEMO_QUEUE, DemoQueuePatient, Localized } from '../services/mock';
import { useQueue } from './QueueContext';

/**
 * Today's patient list of the doctor selected in QueueContext, shared by the front desk (check-in, no-show,
 * walk-in) and the doctor (call next, finish visit). With a backend the list comes from the polled queue
 * (QueueContext.remote) and the buttons call the API; only demo mode uses the local demo list.
 */
export type VisitStatus = 'done' | 'serving' | 'waiting' | 'notArrived' | 'noShow';

export type DeskPatient = DemoQueuePatient & {
  appointmentId?: string;
  /** Demo payment: status "paid" means no cash needs collecting at the desk. */
  payment: PaymentInfo;
  walkIn: boolean;
  noShow: boolean;
  status: VisitStatus;
  /** Urgent priority: called before the others (serial unchanged). */
  priority: boolean;
  priorityReason: UrgentReason | null;
};

type Entry = DemoQueuePatient & {
  payment?: PaymentInfo;
  walkIn: boolean;
  noShow: boolean;
  done: boolean;
  appointmentId?: string;
  priority?: boolean;
  priorityReason?: UrgentReason | null;
  priorityAt?: string | null;
  /** The server's status for this row (backend only). */
  serverStatus?: QueueItem['status'];
};

/** Calling order: urgent patients first (in the order they were marked), then by serial. */
const byCallOrder = (a: DeskPatient & { priorityAt?: string | null }, b: DeskPatient & { priorityAt?: string | null }) =>
  Number(b.priority) - Number(a.priority) || (a.priorityAt ?? '').localeCompare(b.priorityAt ?? '') || a.serial - b.serial;

type DeskContextValue = {
  patients: DeskPatient[];
  counts: { waiting: number; notArrived: number; noShow: number };
  /** Patient with the doctor right now, if any. */
  serving: DeskPatient | null;
  /** Next patient the doctor can call: checked in, urgent ones first, then by serial. */
  nextCallable: DeskPatient | null;
  checkIn: (serial: number) => void;
  setNoShow: (serial: number, noShow: boolean) => void;
  /** Mock QR scan: checks in the next patient who has not arrived. Returns them, or null if none left. */
  scanQr: () => DeskPatient | null;
  /** Registers a walk-in for today (server: POST /v1/queue/{doctorId}/walk-in). Resolves to the new serial. */
  addWalkIn: (input: { name: string; phone: string; age: number; reason: string; urgentReason?: UrgentReason | null }) => Promise<number>;
  /** Mark / unmark a waiting patient as urgent (backend). Rejects with the server's error. */
  setUrgent: (serial: number, reason: UrgentReason | null) => Promise<void>;
  callNext: () => DeskPatient | null;
  finishVisit: (serial: number) => void;
};

const DeskContext = createContext<DeskContextValue | null>(null);

const initialEntries: Entry[] = DEMO_QUEUE.map((patient) => ({ ...patient, walkIn: false, noShow: false, done: false }));

export function DeskProvider({ children }: React.PropsWithChildren) {
  const queue = useQueue();
  const [entries, setEntries] = useState<Entry[]>(initialEntries);
  // Demo mode only (one device plays every role): the patient's own booking carries the payment chosen in the
  // booking wizard. With a backend the payment comes with each queue row from the server.
  const [myAppointments, setMyAppointments] = useState<Appointment[]>([]);
  useEffect(() => {
    if (!isDemoMode()) return;
    const load = () => { getMyAppointments().then(setMyAppointments).catch(() => undefined); };
    load();
    return subscribeAppointments(load);
  }, []);
  const { nowServing, callNext: queueCallNext, remote, applyRemote, refresh } = queue;
  // Consultation fee of the selected doctor (catalog); the demo fee only when the doctor is unknown.
  const fee = catalogDoctor(queue.doctorId)?.fee ?? DEMO.fee;

  // Backend queue (walk-ins included). Without server data: the local demo list in demo mode, otherwise nothing
  // (the connection banner shows).
  const baseEntries = useMemo<Entry[]>(() => {
    if (!remote) return isDemoMode() ? entries : [];
    const doneLocally = new Set(entries.filter((e) => e.done).map((e) => e.serial));
    const fromServer: Entry[] = remote.items.map((item) => ({
      serial: item.serialNumber,
      name: item.patientName,
      phone: item.phone,
      age: item.age,
      summary: item.summary,
      checkedIn: item.checkedIn,
      walkIn: item.walkIn ?? false,
      noShow: item.noShow,
      done: item.status === 'done' || doneLocally.has(item.serialNumber),
      appointmentId: item.appointmentId,
      priority: item.priority ?? false,
      priorityReason: item.priorityReason ?? null,
      priorityAt: item.priorityAt ?? null,
      serverStatus: item.status,
      payment: {
        method: item.paymentMethod ?? 'cash_at_chamber',
        status: item.paymentStatus ?? 'pay_at_chamber',
        transactionId: item.transactionId ?? undefined,
        amount: item.amount ?? fee,
      },
    }));
    return fromServer;
  }, [remote, entries, fee]);

  const myPayment = useMemo(
    () => myAppointments.find((a) => a.doctorId === queue.doctorId && a.serial === queue.serial && a.status !== 'cancelled')?.payment,
    [myAppointments, queue.doctorId, queue.serial],
  );

  const patients = useMemo<DeskPatient[]>(
    () =>
      baseEntries
        .map((entry) => {
          let status: VisitStatus;
          if (entry.noShow) status = 'noShow';
          // Server rows: patients can be called out of serial order, so trust the server's status.
          else if (entry.done || (entry.serverStatus ? entry.serverStatus === 'done' : entry.serial < nowServing)) status = 'done';
          else if (entry.serial === nowServing) status = 'serving';
          else status = entry.checkedIn ? 'waiting' : 'notArrived';
          const payment: PaymentInfo = entry.payment
            ?? (entry.serial === queue.serial && myPayment
              ? myPayment
              : { method: 'cash_at_chamber', status: 'pay_at_chamber', amount: fee });
          return { ...entry, payment, status, priority: entry.priority ?? false, priorityReason: entry.priorityReason ?? null };
        })
        .sort((a, b) => a.serial - b.serial),
    [baseEntries, nowServing, queue.serial, myPayment, fee],
  );

  const serving = patients.find((p) => p.status === 'serving') ?? null;
  const nextCallable = remote
    ? [...patients].filter((p) => p.status === 'waiting').sort(byCallOrder)[0] ?? null
    : patients.find((p) => p.serial > nowServing && p.status === 'waiting') ?? null;
  const counts = useMemo(
    () => ({
      waiting: patients.filter((p) => p.status === 'waiting').length,
      notArrived: patients.filter((p) => p.status === 'notArrived').length,
      noShow: patients.filter((p) => p.status === 'noShow').length,
    }),
    [patients],
  );

  const patch = useCallback((serial: number, changes: Partial<Entry>) => {
    setEntries((current) => current.map((e) => (e.serial === serial ? { ...e, ...changes } : e)));
  }, []);

  /** Calls the backend for a patient (when it is reachable); a failure switches the app to offline demo mode. */
  const callApi = useCallback(
    (serial: number, action: (appointmentId: string) => Promise<QueueResponse>) => {
      const appointmentId = remote?.items.find((item) => item.serialNumber === serial)?.appointmentId;
      if (!isBackendConfigured() || !appointmentId) return;
      // On failure, reload the server's queue so the screen shows what was really saved.
      action(appointmentId).then(applyRemote).catch(() => refresh());
    },
    [remote, applyRemote, refresh],
  );

  const checkIn = useCallback(
    (serial: number) => {
      patch(serial, { checkedIn: true, noShow: false });
      callApi(serial, checkInAppointment);
    },
    [patch, callApi],
  );
  const setNoShow = useCallback(
    (serial: number, noShow: boolean) => {
      patch(serial, { noShow });
      callApi(serial, noShow ? markNoShow : restoreAppointment);
    },
    [patch, callApi],
  );
  const finishVisit = useCallback((serial: number) => patch(serial, { done: true }), [patch]);

  const scanQr = useCallback(() => {
    const target = patients.find((p) => p.status === 'notArrived');
    if (!target) return null;
    checkIn(target.serial);
    return target;
  }, [patients, checkIn]);

  const addWalkIn = useCallback(
    async ({ name, phone, age, reason, urgentReason }: { name: string; phone: string; age: number; reason: string; urgentReason?: UrgentReason | null }) => {
      if (isBackendConfigured()) {
        // Saved on the server (next serial, checked in, urgent if asked); errors reach the walk-in screen.
        const result = await addWalkInApi(queue.doctorId, { name, phone, age, reason, urgentReason: urgentReason ?? null });
        applyRemote(result.queue);
        return result.serialNumber;
      }
      // Pure demo (no backend): the local demo list.
      const serial = baseEntries.reduce((max, e) => Math.max(max, e.serial), 0) + 1;
      const label: Localized = { en: name, bn: name };
      const summary: Localized = { en: reason || 'Walk-in visit', bn: reason || 'ওয়াক-ইন ভিজিট' };
      const entry: Entry = { serial, name: label, phone, age, summary, checkedIn: true, walkIn: true, noShow: false, done: false };
      setEntries((current) => [...current, entry]);
      return serial;
    },
    [baseEntries, queue.doctorId, applyRemote],
  );

  const setUrgent = useCallback(
    async (serial: number, reason: UrgentReason | null) => {
      const appointmentId = remote?.items.find((item) => item.serialNumber === serial)?.appointmentId;
      if (!appointmentId) throw new Error('not on the server');
      applyRemote(await (reason ? setUrgentApi(appointmentId, reason) : clearUrgentApi(appointmentId)));
    },
    [remote, applyRemote],
  );

  const callNext = useCallback(() => {
    if (!nextCallable) return null;
    queueCallNext(nextCallable.serial);
    if (remote && isBackendConfigured()) {
      callNextPatient(remote.doctorId).then(applyRemote).catch(() => refresh());
    }
    return nextCallable;
  }, [nextCallable, queueCallNext, remote, applyRemote, refresh]);

  const value = useMemo<DeskContextValue>(
    () => ({ patients, counts, serving, nextCallable, checkIn, setNoShow, scanQr, addWalkIn, setUrgent, callNext, finishVisit }),
    [patients, counts, serving, nextCallable, checkIn, setNoShow, scanQr, addWalkIn, setUrgent, callNext, finishVisit],
  );

  return <DeskContext.Provider value={value}>{children}</DeskContext.Provider>;
}

export function useDesk() {
  const context = useContext(DeskContext);
  if (!context) throw new Error('useDesk must be used within DeskProvider');
  return context;
}
