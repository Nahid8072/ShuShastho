import type { ComponentProps } from 'react';
import { useEffect, useSyncExternalStore } from 'react';
import type { Ionicons } from '@expo/vector-icons';
import {
  fetchDepartments,
  fetchDoctors,
  fetchHospitals,
  isBackendConfigured,
  isDemoMode,
  type ApiDoctor,
} from './api';
import { subscribeRetry } from './connection';
import {
  CATALOG_HOSPITALS,
  DEPARTMENTS,
  doctors as mockDoctors,
  timeLabel,
  type Department,
  type DemoDoctor,
  type Hospital,
} from './mock';

/**
 * Hospitals, departments and doctors for every screen.
 * - Backend configured: loaded from GET /v1/hospitals, /v1/departments, /v1/doctors (the database). Doctors who
 *   sign up appear here like any other doctor.
 * - Demo mode only (EXPO_PUBLIC_DEMO_MODE="true", or no backend): starts from the mock catalog in mock.ts, and
 *   keeps it when the backend fails.
 * Lookups return undefined for an unknown id; they never substitute another doctor.
 */
type IconName = ComponentProps<typeof Ionicons>['name'];

export type CatalogStatus = 'idle' | 'loading' | 'ready' | 'error';
export type Catalog = { status: CatalogStatus; hospitals: Hospital[]; departments: Department[]; doctors: DemoDoctor[] };

/** Icons are app styling, not data: matched by department id. */
const DEPARTMENT_ICONS: Record<string, IconName> = Object.fromEntries(DEPARTMENTS.map((d) => [d.id, d.icon]));

const demoCatalog: Catalog = { status: 'ready', hospitals: CATALOG_HOSPITALS, departments: DEPARTMENTS, doctors: mockDoctors };
const emptyCatalog: Catalog = { status: 'idle', hospitals: [], departments: [], doctors: [] };

let catalog: Catalog = isDemoMode() ? demoCatalog : emptyCatalog;
let pending: Promise<Catalog> | null = null;
const listeners = new Set<() => void>();

function set(next: Catalog) {
  catalog = next;
  listeners.forEach((listener) => listener());
}

function toDoctor(doctor: ApiDoctor): DemoDoctor {
  return {
    ...doctor,
    nextSlot: doctor.slotTimes.length > 0 ? timeLabel(doctor.slotTimes[0]) : { en: '—', bn: '—' },
    slots: doctor.slotTimes.length,
  };
}

/** Loads the catalog from the backend (once; again after an error or with force). Never rejects. */
export function loadCatalog(force = false): Promise<Catalog> {
  if (!isBackendConfigured()) return Promise.resolve(catalog);
  if (pending) return pending;
  if (catalog.status === 'ready' && !force && !(isDemoMode() && catalog === demoCatalog)) return Promise.resolve(catalog);
  if (!isDemoMode()) set({ ...catalog, status: catalog.status === 'ready' ? 'ready' : 'loading' });
  pending = Promise.all([fetchHospitals(), fetchDepartments(), fetchDoctors()])
    .then(([hospitals, departments, doctors]) => {
      set({
        status: 'ready',
        hospitals,
        departments: departments.map((d) => ({ ...d, icon: DEPARTMENT_ICONS[d.id] ?? 'medkit-outline' })),
        doctors: doctors.map(toDoctor),
      });
      return catalog;
    })
    .catch(() => {
      // Demo mode keeps the mock catalog; otherwise the screens show the error (and the connection banner).
      if (!isDemoMode()) set({ ...catalog, status: catalog.status === 'ready' ? 'ready' : 'error' });
      return catalog;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

export function getCatalog(): Catalog {
  return catalog;
}

subscribeRetry(() => {
  if (catalog.status === 'error') loadCatalog();
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The catalog, loading it on first use. Re-renders when it changes. */
export function useCatalog(): Catalog {
  const value = useSyncExternalStore(subscribe, () => catalog, () => catalog);
  useEffect(() => {
    loadCatalog();
  }, []);
  return value;
}

export function catalogDoctor(id?: string | null): DemoDoctor | undefined {
  return id ? catalog.doctors.find((doctor) => doctor.id === id) : undefined;
}

export function catalogHospital(id?: string | null): Hospital | undefined {
  return id ? catalog.hospitals.find((hospital) => hospital.id === id) : undefined;
}

export function catalogDepartment(id?: string | null): Department | undefined {
  return id ? catalog.departments.find((department) => department.id === id) : undefined;
}
