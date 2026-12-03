import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { Role } from './AuthContext';
import { subscribeRetry } from '../services/connection';
import {
  fetchRecords,
  isDemoConsulted,
  markDemoConsulted,
  subscribeCare,
  type CheckIn,
  type LabReport,
  type PharmacyOrder,
  type Prescription,
  type Records,
} from '../services/care';
import { toIsoDate } from '../utils/format';

/**
 * The signed-in patient's records after the booking: prescriptions, pharmacy orders, recovery check-ins and lab
 * reports (services/care.ts: the server, or the local demo store without a backend). Reloads after every change
 * and on Retry. Only loads for patients; staff screens call care.ts directly.
 */
export type RecordsStatus = 'loading' | 'ready' | 'error';

type JourneyContextValue = {
  status: RecordsStatus;
  records: Records;
  /** The latest prescription, if any. */
  rx: Prescription | null;
  /** The latest pharmacy order for that prescription, if any. */
  order: PharmacyOrder | null;
  /** The latest lab report, if any. */
  report: LabReport | null;
  /** Today's check-in for the latest prescription, once submitted. */
  checkInToday: CheckIn | null;
  /** Pure demo only: the simulated consultation on the live-queue card is over. */
  demoConsulted: boolean;
  completeDemoConsultation: () => void;
  reload: () => void;
};

const EMPTY: Records = { prescriptions: [], orders: [], checkins: [], reports: [] };

const JourneyContext = createContext<JourneyContextValue | null>(null);

export function JourneyProvider({ role, children }: React.PropsWithChildren<{ role?: Role }>) {
  const [records, setRecords] = useState<Records>(EMPTY);
  const [status, setStatus] = useState<RecordsStatus>('loading');
  const isPatient = role === 'patient';

  const reload = useCallback(() => {
    if (!isPatient) return;
    fetchRecords()
      .then((next) => {
        setRecords(next);
        setStatus('ready');
      })
      .catch(() => setStatus((current) => (current === 'ready' ? 'ready' : 'error')));
  }, [isPatient]);

  useEffect(() => {
    reload();
    const offCare = subscribeCare(reload);
    const offRetry = subscribeRetry(reload);
    return () => {
      offCare();
      offRetry();
    };
  }, [reload]);

  const value = useMemo<JourneyContextValue>(() => {
    const rx = records.prescriptions[0] ?? null;
    const today = toIsoDate(new Date());
    return {
      status: isPatient ? status : 'ready',
      records,
      rx,
      order: rx ? records.orders.find((o) => o.prescriptionId === rx.id) ?? null : null,
      report: records.reports[0] ?? null,
      checkInToday: rx ? records.checkins.find((c) => c.prescriptionId === rx.id && c.date === today) ?? null : null,
      // Module state of the demo store; every change to it also replaces `records` (subscribeCare -> reload).
      demoConsulted: isDemoConsulted(),
      completeDemoConsultation: markDemoConsulted,
      reload,
    };
  }, [records, status, isPatient, reload]);

  return <JourneyContext.Provider value={value}>{children}</JourneyContext.Provider>;
}

export function useJourney() {
  const context = useContext(JourneyContext);
  if (!context) throw new Error('useJourney must be used within JourneyProvider');
  return context;
}
