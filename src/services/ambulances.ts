import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useSyncExternalStore } from 'react';
import { usePoll } from '../hooks/usePolling';
import {
  ApiError,
  cancelAmbulanceRequest,
  fetchAmbulanceBooking,
  fetchAmbulances,
  isBackendConfigured,
  isDemoMode,
  postAmbulanceRequest,
  type ApiAmbulance,
  type ApiAmbulanceRequest,
  type ApiAmbulanceType,
  type ApiPickupSource,
} from './api';
import { subscribeRetry } from './connection';
import { demoProfiles } from './data';
import { localUser, tellDemo, type DemoUpdate } from './notifications';

/**
 * Ambulance booking data: AC, non-AC and ICU ambulances around Dhaka.
 * - Backend configured: GET /v1/ambulances (MongoDB `ambulances`), bookings via POST /v1/ambulances/requests.
 * - Demo mode (or no backend): the mock list below; a booking only changes the numbers on this device.
 * All names, phone numbers and fares are fictional demo data (same as backend/app/ambulances.py AMBULANCES).
 */
export type Ambulance = ApiAmbulance;
export type AmbulanceType = ApiAmbulanceType;
export type AmbulanceBooking = ApiAmbulanceRequest;
export type PickupSource = ApiPickupSource;
export type AmbulanceStatus = 'idle' | 'loading' | 'ready' | 'error';
export type AmbulanceState = { status: AmbulanceStatus; ambulances: Ambulance[]; loadedAt: number | null; booking: AmbulanceBooking | null };

export const AMBULANCE_TYPES: AmbulanceType[] = ['basic', 'ac', 'icu'];
export const TRIP_MINUTES = 90;
const BOOKING_KEY = 'shushastho.ambulanceBooking';

type Seed = [id: string, en: string, bn: string, areaEn: string, areaBn: string, lat: number, lng: number, phone: string,
  type: AmbulanceType, units: number, free: number, base: number, perKm: number, hospitalId?: string | null,
  extras?: { oxygen?: boolean; paramedic?: boolean }];

const a = ([id, en, bn, areaEn, areaBn, lat, lng, phone, type, units, free, base, perKm, hospitalId = null, extras = {}]: Seed): Ambulance => ({
  id, name: { en, bn }, area: { en: areaEn, bn: areaBn }, lat, lng, phone, type, hospitalId,
  units, available: free, baseFare: base, farePerKm: perKm,
  oxygen: extras.oxygen ?? true, paramedic: extras.paramedic ?? false, available24h: true,
});

const PARAMEDIC = { paramedic: true };

export const MOCK_AMBULANCES: Ambulance[] = ([
  // Hospital fleets
  ['amb-dhaka-medicare-icu', 'Dhaka Medicare ICU Ambulance', 'ঢাকা মেডিকেয়ার আইসিইউ অ্যাম্বুলেন্স', 'Dhanmondi, Dhaka', 'ধানমন্ডি, ঢাকা', 23.7465, 90.376, '01700-110201', 'icu', 2, 1, 4500, 120, 'dhaka-medicare', PARAMEDIC],
  ['amb-dhaka-medicare-ac', 'Dhaka Medicare AC Ambulance', 'ঢাকা মেডিকেয়ার এসি অ্যাম্বুলেন্স', 'Dhanmondi, Dhaka', 'ধানমন্ডি, ঢাকা', 23.7465, 90.376, '01700-110202', 'ac', 4, 2, 1800, 60, 'dhaka-medicare'],
  ['amb-city-care', 'City Care Ambulance', 'সিটি কেয়ার অ্যাম্বুলেন্স', 'Mirpur 10, Dhaka', 'মিরপুর ১০, ঢাকা', 23.8069, 90.3687, '01700-110301', 'ac', 3, 1, 1600, 55, 'city-care'],
  ['amb-niramoy', 'Niramoy Ambulance', 'নিরাময় অ্যাম্বুলেন্স', 'Mohammadpur, Dhaka', 'মোহাম্মদপুর, ঢাকা', 23.764, 90.3586, '01700-110401', 'basic', 2, 2, 900, 40, 'niramoy'],
  ['amb-gulshan-lakeview', 'Gulshan Lakeview Critical Care Ambulance', 'গুলশান লেকভিউ ক্রিটিক্যাল কেয়ার অ্যাম্বুলেন্স', 'Gulshan 2, Dhaka', 'গুলশান ২, ঢাকা', 23.7935, 90.4148, '01700-110501', 'icu', 3, 2, 5000, 130, 'gulshan-lakeview', PARAMEDIC],
  ['amb-uttara-crescent', 'Uttara Crescent Ambulance', 'উত্তরা ক্রিসেন্ট অ্যাম্বুলেন্স', 'Uttara Sector 7, Dhaka', 'উত্তরা সেক্টর ৭, ঢাকা', 23.871, 90.398, '01700-110601', 'ac', 5, 3, 1700, 55, 'uttara-crescent'],
  ['amb-shyamoli-cardiac', 'Shyamoli Heart Cardiac Ambulance', 'শ্যামলী হার্ট কার্ডিয়াক অ্যাম্বুলেন্স', 'Shyamoli, Dhaka', 'শ্যামলী, ঢাকা', 23.774, 90.365, '01700-110701', 'icu', 2, 0, 4800, 125, 'shyamoli-heart-chest', PARAMEDIC],
  ['amb-jatrabari-trauma', 'Jatrabari Trauma Rescue Ambulance', 'যাত্রাবাড়ী ট্রমা রেসকিউ অ্যাম্বুলেন্স', 'Jatrabari, Dhaka', 'যাত্রাবাড়ী, ঢাকা', 23.71, 90.434, '01700-110801', 'icu', 2, 1, 4200, 115, 'jatrabari-trauma', PARAMEDIC],
  ['amb-bashundhara-shishu', 'Bashundhara Mother & Child Ambulance', 'বসুন্ধরা মা ও শিশু অ্যাম্বুলেন্স', 'Bashundhara R/A, Dhaka', 'বসুন্ধরা আ/এ, ঢাকা', 23.819, 90.429, '01700-110901', 'ac', 2, 1, 1800, 60, 'bashundhara-shishu-matri'],
  // Private services
  ['amb-dhanmondi-rescue', 'Dhanmondi Rescue Ambulance Service', 'ধানমন্ডি রেসকিউ অ্যাম্বুলেন্স সার্ভিস', 'Dhanmondi 15, Dhaka', 'ধানমন্ডি ১৫, ঢাকা', 23.744, 90.37, '01800-220101', 'basic', 6, 4, 800, 35],
  ['amb-mirpur-seba', 'Mirpur Seba Ambulance', 'মিরপুর সেবা অ্যাম্বুলেন্স', 'Mirpur 1, Dhaka', 'মিরপুর ১, ঢাকা', 23.798, 90.353, '01800-220201', 'ac', 4, 2, 1500, 50],
  ['amb-badda-alo', 'Badda Alo Ambulance', 'বাড্ডা আলো অ্যাম্বুলেন্স', 'Middle Badda, Dhaka', 'মধ্য বাড্ডা, ঢাকা', 23.78, 90.426, '01800-220301', 'basic', 3, 0, 850, 35, null, { oxygen: false }],
  ['amb-motijheel-24', 'Motijheel 24 Ambulance', 'মতিঝিল ২৪ অ্যাম্বুলেন্স', 'Motijheel, Dhaka', 'মতিঝিল, ঢাকা', 23.733, 90.4172, '01800-220401', 'ac', 3, 2, 1600, 55],
  ['amb-old-dhaka-sheba', 'Old Dhaka Sheba Ambulance', 'পুরান ঢাকা সেবা অ্যাম্বুলেন্স', 'Lalbagh, Old Dhaka', 'লালবাগ, পুরান ঢাকা', 23.719, 90.388, '01800-220501', 'basic', 4, 3, 750, 30],
  ['amb-mohakhali-lifeline', 'Mohakhali Lifeline ICU Ambulance', 'মহাখালী লাইফলাইন আইসিইউ অ্যাম্বুলেন্স', 'Mohakhali, Dhaka', 'মহাখালী, ঢাকা', 23.78, 90.4, '01800-220601', 'icu', 2, 1, 4600, 120, null, PARAMEDIC],
  ['amb-uttara-dorshon', 'Uttara Dorshon Ambulance', 'উত্তরা দর্শন অ্যাম্বুলেন্স', 'Uttara Sector 11, Dhaka', 'উত্তরা সেক্টর ১১, ঢাকা', 23.876, 90.389, '01800-220701', 'basic', 3, 2, 900, 38],
] as Seed[]).map(a);

/** Rough arrival time in Dhaka traffic (~18 km/h plus 5 min to dispatch); same as the backend's eta_minutes. */
export function etaMinutes(km: number | null): number {
  return km === null ? 25 : 5 + Math.round((km / 18) * 60);
}

/** Estimated fare in taka: base fare covers the first 5 km, then per km; rounded up to the next 50. */
export function estimateFare(ambulance: Ambulance, km: number | null): number {
  const extra = km === null ? 0 : Math.max(0, km - 5) * ambulance.farePerKm;
  return Math.ceil((ambulance.baseFare + extra) / 50) * 50;
}

/** Demo mode: the bell of the patient who booked and of the hospital's staff (the server does this otherwise). */
function tellBooking(booking: AmbulanceBooking, patient: DemoUpdate['patient'], staff: DemoUpdate['staff'], by?: 'patient' | 'hospital') {
  const name = booking.patientName ?? '';
  demoProfiles().then((profiles) => tellDemo(profiles, {
    patient, staff, patientPhone: booking.bookedBy, hospitalId: booking.hospitalId ?? undefined,
    patientName: name ? { en: name, bn: name } : undefined,
    note: { by, reference: booking.reference, ambulanceType: booking.type, placeName: booking.ambulanceName, plate: booking.plate ?? undefined },
  })).catch(() => undefined);
}

let state: AmbulanceState = {
  status: isDemoMode() ? 'ready' : 'idle',
  ambulances: isDemoMode() ? MOCK_AMBULANCES.map((x) => ({ ...x })) : [],
  loadedAt: isDemoMode() ? Date.now() : null,
  booking: null,
};
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: Partial<AmbulanceState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function changeFree(ambulanceId: string, delta: number) {
  set({
    ambulances: state.ambulances.map((x) => (x.id !== ambulanceId ? x
      : { ...x, available: Math.min(x.units, Math.max(0, x.available + delta)) })),
  });
}

function saveBooking(booking: AmbulanceBooking | null) {
  (booking ? AsyncStorage.setItem(BOOKING_KEY, JSON.stringify(booking)) : AsyncStorage.removeItem(BOOKING_KEY)).catch(() => undefined);
}

const isActive = (b: AmbulanceBooking | null) =>
  !!b && (b.status === 'booked' || b.status === 'assigned') && new Date(b.endsAt).getTime() > Date.now();

/** The hospital cancelled it and the patient has not closed the notice yet. */
const isHospitalCancelled = (b: AmbulanceBooking | null) =>
  b?.status === 'cancelled' && b.cancelledBy === 'hospital' && new Date(b.endsAt).getTime() > Date.now();

/**
 * Re-read the booking from the server, so the patient sees the vehicle the hospital assigned (plate and driver).
 * Cancelled by the hospital: it is kept, for the notice, until the patient closes it. Ended otherwise: dropped.
 */
export function refreshBooking(): void {
  restoreBooking();
  const booking = state.booking;
  if (!booking || !isActive(booking) || booking.id.startsWith('local-') || !isBackendConfigured()) return;
  const update = (fresh: AmbulanceBooking | null) => {
    if (state.booking?.id !== booking.id) return;
    const next = isActive(fresh) || isHospitalCancelled(fresh) ? fresh : null;
    set({ booking: next });
    saveBooking(next);
    if (!isActive(next)) loadAmbulances();
  };
  fetchAmbulanceBooking(booking.id).then(update).catch((error) => {
    // The server does not know this booking (any more); every other failure keeps it.
    if (error instanceof ApiError && error.code === 'booking_not_found') update(null);
  });
}

/** The patient closed the "cancelled by the hospital" notice. */
export function dismissCancelledBooking(): void {
  if (state.booking?.status !== 'cancelled') return;
  set({ booking: null });
  saveBooking(null);
}

/** The booking the hospital cancelled, for the patient's notice; checked every 15 s while the screen is focused. */
export function useCancelledBooking(): AmbulanceBooking | null {
  usePoll(refreshBooking, 15_000);
  const booking = useSyncExternalStore(subscribe, () => state.booking, () => state.booking);
  return booking?.cancelledBy === 'hospital' ? booking : null;
}

let restored = false;
function restoreBooking() {
  if (restored) return;
  restored = true;
  AsyncStorage.getItem(BOOKING_KEY)
    .then((raw) => {
      const booking = raw ? (JSON.parse(raw) as AmbulanceBooking) : null;
      if (isActive(booking)) {
        set({ booking });
        refreshBooking(); // the server may already know more (the hospital sent a vehicle, or the trip ended)
      } else if (isHospitalCancelled(booking)) set({ booking });
      else if (raw) saveBooking(null);
    })
    .catch(() => undefined);
}

/** Loads (or refreshes) the ambulance list. Never rejects. */
export function loadAmbulances(): Promise<void> {
  restoreBooking();
  if (!isBackendConfigured()) return Promise.resolve();
  if (pending) return pending;
  if (state.status !== 'ready') set({ status: 'loading' });
  pending = fetchAmbulances()
    .then((ambulances) => set({ status: 'ready', ambulances, loadedAt: Date.now() }))
    .catch(() => {
      if (!isDemoMode()) set({ status: state.status === 'ready' ? 'ready' : 'error' });
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

subscribeRetry(() => {
  if (state.status === 'error') loadAmbulances();
});

export type BookResult = { ok: true; booking: AmbulanceBooking } | { ok: false; reason: 'no_ambulance_free' | 'has_booking' | 'failed' };

/** Books one vehicle from this service. One active booking per device. */
export async function bookAmbulance(
  ambulance: Ambulance,
  details: {
    pickup: string; distanceKm: number | null; name?: string; phone?: string;
    /** Map point to send the vehicle to (home pin or the phone's location), null when only the text is known. */
    point: { lat: number; lng: number } | null; source: PickupSource;
  },
): Promise<BookResult> {
  if (isActive(state.booking)) return { ok: false, reason: 'has_booking' };
  if (!isBackendConfigured()) {
    if (ambulance.available <= 0) return { ok: false, reason: 'no_ambulance_free' };
    const now = new Date();
    const booking: AmbulanceBooking = {
      id: `local-${now.getTime()}`, reference: `AMB-${1000 + Math.floor(Math.random() * 9000)}`,
      ambulanceId: ambulance.id, ambulanceName: ambulance.name, type: ambulance.type, driverPhone: ambulance.phone,
      pickup: details.pickup.trim(), etaMinutes: etaMinutes(details.distanceKm), status: 'booked',
      pickupLat: details.point?.lat ?? null, pickupLng: details.point?.lng ?? null, pickupSource: details.source,
      hospitalId: ambulance.hospitalId, patientName: details.name ?? '', phone: details.phone ?? null, bookedBy: localUser(),
      createdAt: now.toISOString(), endsAt: new Date(now.getTime() + TRIP_MINUTES * 60_000).toISOString(),
    };
    changeFree(ambulance.id, -1);
    set({ booking });
    saveBooking(booking);
    tellBooking(booking, 'ambulance_booked', 'staff_ambulance_new');
    return { ok: true, booking };
  }
  try {
    const result = await postAmbulanceRequest({
      ambulanceId: ambulance.id, pickup: details.pickup.trim(), patientName: details.name, phone: details.phone,
      distanceKm: details.distanceKm ?? undefined, pickupSource: details.source,
      ...(details.point ? { pickupLat: details.point.lat, pickupLng: details.point.lng } : {}),
    });
    set({
      booking: result.request,
      ambulances: state.ambulances.map((x) => (x.id === result.ambulance.id ? result.ambulance : x)),
    });
    saveBooking(result.request);
    return { ok: true, booking: result.request };
  } catch (error) {
    if (error instanceof ApiError && error.code === 'no_ambulance_free') {
      loadAmbulances();
      return { ok: false, reason: 'no_ambulance_free' };
    }
    return { ok: false, reason: 'failed' };
  }
}

/** Cancels the booking and gives the vehicle back. */
export async function cancelAmbulance(): Promise<boolean> {
  const booking = state.booking;
  if (!booking) return true;
  if (isBackendConfigured() && !booking.id.startsWith('local-')) {
    try {
      await cancelAmbulanceRequest(booking.id);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) return false;
    }
    set({ booking: null });
    saveBooking(null);
    loadAmbulances();
    return true;
  }
  if (isActive(booking)) {
    changeFree(booking.ambulanceId, 1);
    if (!isBackendConfigured()) tellBooking(booking, 'ambulance_cancelled', 'staff_ambulance_cancelled', 'patient');
  }
  set({ booking: null });
  saveBooking(null);
  return true;
}

/** Demo mode: the fictional vehicle the front desk sends. */
export const DEMO_VEHICLE = { id: 'demo-vehicle', plate: 'Dhaka Metro-Chha 71-0001', driverName: 'Rafiq Mia' };

/** Demo mode (no backend): the front desk sends the vehicle, so the patient's screen shows its plate and driver. */
export function dispatchLocalBooking(): void {
  if (state.booking?.status !== 'booked') return;
  const booking: AmbulanceBooking = {
    ...state.booking, status: 'assigned', vehicleId: DEMO_VEHICLE.id, plate: DEMO_VEHICLE.plate, driverName: DEMO_VEHICLE.driverName,
  };
  set({ booking });
  saveBooking(booking);
  tellBooking(booking, 'ambulance_sent', undefined);
}

/** Demo mode (no backend): the front desk cancels, so the patient's screen shows the notice. */
export function cancelLocalBookingByHospital(): void {
  if (!state.booking || !isActive(state.booking)) return;
  const booking: AmbulanceBooking = { ...state.booking, status: 'cancelled', cancelledBy: 'hospital' };
  changeFree(booking.ambulanceId, 1);
  set({ booking });
  saveBooking(booking);
  tellBooking(booking, 'ambulance_cancelled', 'staff_ambulance_cancelled', 'hospital');
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Ambulance data, loaded on first use and refreshed every minute while the screen is open. */
export function useAmbulances(): AmbulanceState & { activeBooking: AmbulanceBooking | null } {
  const value = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => {
    loadAmbulances();
    refreshBooking();
    const timer = setInterval(() => {
      loadAmbulances();
      if (state.booking && !isActive(state.booking) && !isHospitalCancelled(state.booking)) {
        if (!isBackendConfigured() && state.booking.status !== 'cancelled') changeFree(state.booking.ambulanceId, 1);
        set({ booking: null });
        saveBooking(null);
      }
    }, 60_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return { ...value, activeBooking: isActive(value.booking) ? value.booking : null };
}

/**
 * Demo mode (no backend): the booking made on this device (also a cancelled / finished one is dropped), so the
 * hospital screens (another demo account) can show where to send the ambulance.
 */
export function useLocalBooking(): AmbulanceBooking | null {
  useEffect(() => {
    restoreBooking();
  }, []);
  return useSyncExternalStore(subscribe, () => state.booking, () => state.booking);
}
