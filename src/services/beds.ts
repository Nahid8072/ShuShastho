import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';
import {
  ApiError,
  cancelBedRequest,
  fetchBedHospitals,
  isBackendConfigured,
  isDemoMode,
  postBedRequest,
  type ApiBedRequest,
} from './api';
import { subscribeRetry } from './connection';
import { demoProfiles } from './data';
import { tellDemo } from './notifications';
import { CATALOG_HOSPITALS, type BedType, type Hospital, type HospitalBeds } from './mock';

/**
 * Emergency bed finder data: free general beds, cabins, ICU, CCU and NICU at Dhaka hospitals.
 * - Backend configured: GET /v1/beds (MongoDB `bed_hospitals`), and bed holds via POST /v1/beds/requests.
 * - Demo mode (or no backend): the mock list below; holds only change the numbers on this device.
 * All bed figures are fictional demo data; so are all hospital names except BIRDEM (real, see mock.ts).
 */
export type BedHospital = Omit<Hospital, 'beds'> & { beds: HospitalBeds };
export type BedHold = ApiBedRequest;
export type BedsStatus = 'idle' | 'loading' | 'ready' | 'error';
export type BedsState = { status: BedsStatus; hospitals: BedHospital[]; loadedAt: number | null; hold: BedHold | null };

export const HOLD_MINUTES = 30;
const HOLD_KEY = 'shushastho.bedHold';

/** Emergency-only hospitals across Dhaka (same as backend/app/beds.py EMERGENCY_HOSPITALS). */
const EMERGENCY_HOSPITALS: BedHospital[] = [
  {
    id: 'gulshan-lakeview',
    name: { en: 'Gulshan Lakeview Hospital', bn: 'গুলশান লেকভিউ হাসপাতাল' },
    area: { en: 'Gulshan 2, Dhaka', bn: 'গুলশান ২, ঢাকা' },
    address: { en: 'Road 90, Gulshan 2', bn: 'রোড ৯০, গুলশান ২' },
    lat: 23.7935,
    lng: 90.4148,
    emergency24h: true,
    beds: { general: { total: 150, available: 11 }, cabin: { total: 60, available: 7 }, icu: { total: 24, available: 3 }, ccu: { total: 12, available: 2 }, nicu: { total: 14, available: 2 } },
  },
  {
    id: 'uttara-crescent',
    name: { en: 'Uttara Crescent Medical College Hospital', bn: 'উত্তরা ক্রিসেন্ট মেডিকেল কলেজ হাসপাতাল' },
    area: { en: 'Uttara Sector 7, Dhaka', bn: 'উত্তরা সেক্টর ৭, ঢাকা' },
    address: { en: 'Road 15, Sector 7', bn: 'রোড ১৫, সেক্টর ৭' },
    lat: 23.871,
    lng: 90.398,
    emergency24h: true,
    beds: { general: { total: 220, available: 23 }, cabin: { total: 50, available: 4 }, icu: { total: 20, available: 1 }, ccu: { total: 10, available: 0 }, nicu: { total: 16, available: 4 } },
  },
  {
    id: 'motijheel-central',
    name: { en: 'Motijheel Central General Hospital', bn: 'মতিঝিল সেন্ট্রাল জেনারেল হাসপাতাল' },
    area: { en: 'Motijheel, Dhaka', bn: 'মতিঝিল, ঢাকা' },
    address: { en: 'Dilkusha C/A', bn: 'দিলকুশা বা/এ' },
    lat: 23.733,
    lng: 90.4172,
    emergency24h: true,
    beds: { general: { total: 180, available: 17 }, cabin: { total: 30, available: 2 }, icu: { total: 12, available: 0 }, ccu: { total: 8, available: 1 }, nicu: { total: 0, available: 0 } },
  },
  {
    id: 'banani-sobuj',
    name: { en: 'Banani Sobuj Clinic', bn: 'বনানী সবুজ ক্লিনিক' },
    area: { en: 'Banani, Dhaka', bn: 'বনানী, ঢাকা' },
    address: { en: 'Road 11, Banani', bn: 'রোড ১১, বনানী' },
    lat: 23.7937,
    lng: 90.4043,
    emergency24h: true,
    beds: { general: { total: 40, available: 5 }, cabin: { total: 25, available: 6 }, icu: { total: 6, available: 2 }, ccu: { total: 0, available: 0 }, nicu: { total: 0, available: 0 } },
  },
  {
    id: 'bashundhara-shishu-matri',
    name: { en: 'Bashundhara Mother & Child Hospital', bn: 'বসুন্ধরা মা ও শিশু হাসপাতাল' },
    area: { en: 'Bashundhara R/A, Dhaka', bn: 'বসুন্ধরা আ/এ, ঢাকা' },
    address: { en: 'Block C, Bashundhara', bn: 'ব্লক সি, বসুন্ধরা' },
    lat: 23.819,
    lng: 90.429,
    emergency24h: true,
    beds: { general: { total: 80, available: 8 }, cabin: { total: 30, available: 3 }, icu: { total: 8, available: 1 }, ccu: { total: 0, available: 0 }, nicu: { total: 24, available: 6 } },
  },
  {
    id: 'shyamoli-heart-chest',
    name: { en: 'Shyamoli Heart & Chest Institute', bn: 'শ্যামলী হার্ট অ্যান্ড চেস্ট ইনস্টিটিউট' },
    area: { en: 'Shyamoli, Dhaka', bn: 'শ্যামলী, ঢাকা' },
    address: { en: 'Ring Road, Shyamoli', bn: 'রিং রোড, শ্যামলী' },
    lat: 23.774,
    lng: 90.365,
    emergency24h: true,
    beds: { general: { total: 90, available: 6 }, cabin: { total: 20, available: 1 }, icu: { total: 18, available: 2 }, ccu: { total: 20, available: 4 }, nicu: { total: 0, available: 0 } },
  },
  {
    id: 'lalbagh-community',
    name: { en: 'Lalbagh Community Hospital', bn: 'লালবাগ কমিউনিটি হাসপাতাল' },
    area: { en: 'Lalbagh, Old Dhaka', bn: 'লালবাগ, পুরান ঢাকা' },
    address: { en: 'Lalbagh Road', bn: 'লালবাগ রোড' },
    lat: 23.719,
    lng: 90.388,
    emergency24h: true,
    beds: { general: { total: 70, available: 12 }, cabin: { total: 10, available: 0 }, icu: { total: 4, available: 0 }, ccu: { total: 0, available: 0 }, nicu: { total: 6, available: 1 } },
  },
  {
    id: 'badda-shanti',
    name: { en: 'Badda Shanti Hospital', bn: 'বাড্ডা শান্তি হাসপাতাল' },
    area: { en: 'Middle Badda, Dhaka', bn: 'মধ্য বাড্ডা, ঢাকা' },
    address: { en: 'Pragati Sarani, Badda', bn: 'প্রগতি সরণি, বাড্ডা' },
    lat: 23.78,
    lng: 90.426,
    emergency24h: true,
    beds: { general: { total: 65, available: 4 }, cabin: { total: 15, available: 2 }, icu: { total: 6, available: 1 }, ccu: { total: 4, available: 0 }, nicu: { total: 6, available: 0 } },
  },
  {
    id: 'jatrabari-trauma',
    name: { en: 'Jatrabari Highway Trauma Centre', bn: 'যাত্রাবাড়ী হাইওয়ে ট্রমা সেন্টার' },
    area: { en: 'Jatrabari, Dhaka', bn: 'যাত্রাবাড়ী, ঢাকা' },
    address: { en: 'Dhaka–Chattogram Highway', bn: 'ঢাকা–চট্টগ্রাম মহাসড়ক' },
    lat: 23.71,
    lng: 90.434,
    emergency24h: true,
    beds: { general: { total: 100, available: 9 }, cabin: { total: 12, available: 1 }, icu: { total: 14, available: 3 }, ccu: { total: 0, available: 0 }, nicu: { total: 0, available: 0 } },
  },
  {
    id: 'tejgaon-nagar',
    name: { en: 'Tejgaon Nagar General Hospital', bn: 'তেজগাঁও নগর জেনারেল হাসপাতাল' },
    area: { en: 'Tejgaon, Dhaka', bn: 'তেজগাঁও, ঢাকা' },
    address: { en: 'Tejgaon Link Road', bn: 'তেজগাঁও লিংক রোড' },
    lat: 23.76,
    lng: 90.393,
    emergency24h: true,
    beds: { general: { total: 130, available: 0 }, cabin: { total: 24, available: 0 }, icu: { total: 10, available: 1 }, ccu: { total: 6, available: 1 }, nicu: { total: 8, available: 2 } },
  },
  {
    id: 'khilgaon-nirapod',
    name: { en: 'Khilgaon Nirapod Maternity Centre', bn: 'খিলগাঁও নিরাপদ মাতৃসদন' },
    area: { en: 'Khilgaon, Dhaka', bn: 'খিলগাঁও, ঢাকা' },
    address: { en: 'Taltola, Khilgaon', bn: 'তালতলা, খিলগাঁও' },
    lat: 23.751,
    lng: 90.425,
    emergency24h: true,
    beds: { general: { total: 35, available: 3 }, cabin: { total: 12, available: 2 }, icu: { total: 0, available: 0 }, ccu: { total: 0, available: 0 }, nicu: { total: 10, available: 2 } },
  },
  {
    id: 'mohakhali-sebaghar',
    name: { en: 'Mohakhali Sebaghar Hospital', bn: 'মহাখালী সেবাঘর হাসপাতাল' },
    area: { en: 'Mohakhali, Dhaka', bn: 'মহাখালী, ঢাকা' },
    address: { en: 'Wireless Gate, Mohakhali', bn: 'ওয়্যারলেস গেট, মহাখালী' },
    lat: 23.78,
    lng: 90.4,
    emergency24h: true,
    beds: { general: { total: 110, available: 15 }, cabin: { total: 35, available: 5 }, icu: { total: 16, available: 4 }, ccu: { total: 8, available: 2 }, nicu: { total: 10, available: 1 } },
  },
];

export const MOCK_BED_HOSPITALS: BedHospital[] = [
  ...CATALOG_HOSPITALS.filter((h): h is BedHospital => !!h.beds),
  ...EMERGENCY_HOSPITALS,
];

const clone = (list: BedHospital[]) => list.map((h) => ({
  ...h,
  beds: Object.fromEntries(Object.entries(h.beds).map(([k, v]) => [k, { ...v }])) as HospitalBeds,
}));

let state: BedsState = {
  status: isDemoMode() ? 'ready' : 'idle',
  hospitals: isDemoMode() ? clone(MOCK_BED_HOSPITALS) : [],
  loadedAt: isDemoMode() ? Date.now() : null,
  hold: null,
};
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: Partial<BedsState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function changeFree(hospitalId: string, type: BedType, delta: number) {
  set({
    hospitals: state.hospitals.map((h) => (h.id !== hospitalId ? h : {
      ...h,
      beds: { ...h.beds, [type]: { ...h.beds[type], available: Math.max(0, h.beds[type].available + delta) } },
    })),
  });
}

/** Demo mode: the bell of the patient and of the hospital's staff (the server does this otherwise). */
function tellHold(hold: BedHold, ended: boolean) {
  demoProfiles().then((profiles) => tellDemo(profiles, {
    patient: ended ? 'bed_cancelled' : 'bed_held', staff: ended ? 'staff_bed_cancelled' : 'staff_bed_new', hospitalId: hold.hospitalId,
    note: { by: ended ? 'patient' : undefined, reference: hold.reference, bedType: hold.bedType, placeName: hold.hospitalName },
  })).catch(() => undefined);
}

function saveHold(hold: BedHold | null) {
  (hold ? AsyncStorage.setItem(HOLD_KEY, JSON.stringify(hold)) : AsyncStorage.removeItem(HOLD_KEY)).catch(() => undefined);
}

const isActive = (hold: BedHold | null) => !!hold && hold.status === 'held' && new Date(hold.expiresAt).getTime() > Date.now();

let restored = false;
function restoreHold() {
  if (restored) return;
  restored = true;
  AsyncStorage.getItem(HOLD_KEY)
    .then((raw) => {
      const hold = raw ? (JSON.parse(raw) as BedHold) : null;
      if (isActive(hold)) set({ hold });
      else if (raw) saveHold(null);
    })
    .catch(() => undefined);
}

/** Loads (or refreshes) the bed list. Never rejects. */
export function loadBeds(): Promise<void> {
  restoreHold();
  if (!isBackendConfigured()) return Promise.resolve();
  if (pending) return pending;
  if (state.status !== 'ready') set({ status: 'loading' });
  pending = fetchBedHospitals()
    .then((hospitals) => set({ status: 'ready', hospitals, loadedAt: Date.now() }))
    .catch(() => {
      // Demo mode keeps the mock list; otherwise the screen shows the error (999 stays at the top).
      if (!isDemoMode()) set({ status: state.status === 'ready' ? 'ready' : 'error' });
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

subscribeRetry(() => {
  if (state.status === 'error') loadBeds();
});

export type HoldResult = { ok: true; hold: BedHold } | { ok: false; reason: 'no_bed_free' | 'has_hold' | 'failed' };

/** Holds one bed of this type for HOLD_MINUTES. One active hold per device. */
export async function holdBed(hospital: BedHospital, bedType: BedType, patient: { name?: string; phone?: string }): Promise<HoldResult> {
  if (isActive(state.hold)) return { ok: false, reason: 'has_hold' };
  if (!isBackendConfigured()) {
    if (hospital.beds[bedType].available <= 0) return { ok: false, reason: 'no_bed_free' };
    const now = new Date();
    const hold: BedHold = {
      id: `local-${now.getTime()}`, reference: `BED-${1000 + Math.floor(Math.random() * 9000)}`,
      hospitalId: hospital.id, hospitalName: hospital.name, bedType, status: 'held',
      createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + HOLD_MINUTES * 60_000).toISOString(),
    };
    changeFree(hospital.id, bedType, -1);
    set({ hold });
    saveHold(hold);
    tellHold(hold, false);
    return { ok: true, hold };
  }
  try {
    const result = await postBedRequest({ hospitalId: hospital.id, bedType, patientName: patient.name, phone: patient.phone });
    set({
      hold: result.request,
      hospitals: state.hospitals.map((h) => (h.id === result.hospital.id ? result.hospital : h)),
    });
    saveHold(result.request);
    return { ok: true, hold: result.request };
  } catch (error) {
    if (error instanceof ApiError && error.code === 'no_bed_free') {
      loadBeds();
      return { ok: false, reason: 'no_bed_free' };
    }
    return { ok: false, reason: 'failed' };
  }
}

/** Gives the held bed back. */
export async function releaseHold(): Promise<boolean> {
  const hold = state.hold;
  if (!hold) return true;
  if (isBackendConfigured() && !hold.id.startsWith('local-')) {
    try {
      await cancelBedRequest(hold.id);
    } catch (error) {
      // Already expired / cancelled on the server: just forget it here.
      if (!(error instanceof ApiError && error.status === 404)) return false;
    }
    set({ hold: null });
    saveHold(null);
    loadBeds();
    return true;
  }
  if (isActive(hold)) {
    changeFree(hold.hospitalId, hold.bedType, 1);
    if (!isBackendConfigured()) tellHold(hold, true);
  }
  set({ hold: null });
  saveHold(null);
  return true;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Bed data, loaded on first use and refreshed every minute while the screen is open. */
export function useBeds(): BedsState & { activeHold: BedHold | null } {
  const value = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => {
    loadBeds();
    const timer = setInterval(() => {
      loadBeds();
      // An expired hold disappears from the screen (the server releases the bed on its side).
      if (state.hold && !isActive(state.hold)) {
        if (!isBackendConfigured()) changeFree(state.hold.hospitalId, state.hold.bedType, 1);
        set({ hold: null });
        saveHold(null);
      }
    }, 60_000);
    return () => clearInterval(timer);
  }, []);
  return { ...value, activeHold: isActive(value.hold) ? value.hold : null };
}
