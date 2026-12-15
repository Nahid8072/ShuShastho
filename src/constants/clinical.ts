import type { TranslationKey } from './i18n';

/**
 * Fixed clinical settings of the app's forms. They are app configuration, not patient data, so they live here
 * and not in services/mock.ts. Keep them in step with the backend (backend/app/care.py, backend/app/clinic.py).
 */

/** Recovery check-in temperature stepper (°F). */
export const CHECKIN = {
  defaultTempF: 98.6,
  minTempF: 96,
  maxTempF: 106,
  /** Temperature at or above this is a warning sign on its own. */
  redFlagTempF: 103,
};

/** Dengue warning signs asked in the recovery check-in; ticking any of them is a red flag. */
export const checkinSymptoms = [
  { id: 'belly', labelKey: 'symBelly' },
  { id: 'bleeding', labelKey: 'symBleeding' },
  { id: 'vomiting', labelKey: 'symVomiting' },
  { id: 'weakness', labelKey: 'symWeakness' },
] as const satisfies readonly { id: string; labelKey: TranslationKey }[];

/** Minutes the queue estimate counts per patient (backend/app/clinic.py MINUTES_PER_PATIENT). */
export const MINUTES_PER_PATIENT = 5;

/** Staff queue screens (front desk, doctor, hospital admin) reload the queue from the server this often. */
export const STAFF_QUEUE_POLL_MS = 15_000;
