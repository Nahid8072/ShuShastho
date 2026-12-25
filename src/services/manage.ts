import { apiRequest, isRecord, type ApiAmbulanceRequest, type ApiAmbulanceType, type ApiBedHospital, type ApiBedType } from './api';
import type { Localized } from './mock';

/**
 * Hospital admin "Manage" (backend/app/manage.py, prefix /v1/admin/manage). Needs the backend: every call is checked
 * on the server (hospital admin only, their own hospital from the session, inputs validated, every change audited).
 * Temporary passwords come back once, in the response that made them; the app shows them and never stores them.
 */

export type ManagedAccount = { phone: string; email: string; active: boolean; mustChangePassword: boolean };

export type ManagedDoctor = {
  id: string;
  name: Localized;
  specialty: Localized | null;
  departmentId: string;
  degrees: string;
  bmdc: string;
  fee: number;
  room: string;
  weekdays: number[];
  days: Localized | null;
  slotTimes: string[];
  startTime: string;
  slotsPerDay: number;
  slotMinutes: number;
  active: boolean;
  account: ManagedAccount | null;
};

export type DoctorInput = {
  name: string; nameBn: string; departmentId: string; bmdc: string; degrees: string; fee: number; room: string;
  weekdays: number[]; startTime: string; slotsPerDay: number; slotMinutes: number; phone: string; email: string;
};
export type DoctorPatch = Partial<Omit<DoctorInput, 'phone' | 'email'>>;

export type ManagedStaff = {
  phone: string; name: string; email: string; staffId: string; designation: string;
  approval: string; active: boolean; mustChangePassword: boolean; createdAt: string;
};
export type StaffInput = { name: string; phone: string; email: string; staffId: string; designation: string };

export type BedHold = {
  id: string; reference: string; bedType: ApiBedType; patientName: string; phone: string | null;
  status: string; createdAt: string; expiresAt: string;
};
export type BedOverview = { hospital: ApiBedHospital; holds: BedHold[] };

export type VehicleStatus = 'available' | 'busy' | 'off';
export type Vehicle = {
  id: string; type: ApiAmbulanceType; plate: string; driverName: string; driverPhone: string;
  status: VehicleStatus; currentRequestId: string | null;
};
export type VehicleInput = { type: ApiAmbulanceType; plate: string; driverName: string; driverPhone: string; status: VehicleStatus };
export type Fleet = { vehicles: Vehicle[]; requests: ApiAmbulanceRequest[] };

const BASE = '/v1/admin/manage';
const enc = encodeURIComponent;
const body = (value: unknown): RequestInit => ({ body: JSON.stringify(value) });

const isDoctor = (v: unknown): v is ManagedDoctor => isRecord(v) && typeof v.id === 'string' && isRecord(v.name) && Array.isArray(v.slotTimes);
const isStaff = (v: unknown): v is ManagedStaff => isRecord(v) && typeof v.phone === 'string' && typeof v.name === 'string';
const isVehicle = (v: unknown): v is Vehicle => isRecord(v) && typeof v.id === 'string' && typeof v.plate === 'string';
const isRequest = (v: unknown): v is ApiAmbulanceRequest => isRecord(v) && typeof v.id === 'string' && typeof v.reference === 'string';
const listOf = <T,>(check: (v: unknown) => v is T) => (v: unknown): v is T[] => Array.isArray(v) && v.every(check);
const withPassword = <K extends string, T>(key: K, check: (v: unknown) => v is T) =>
  (v: unknown): v is Record<K, T> & { tempPassword: string } =>
    isRecord(v) && typeof v.tempPassword === 'string' && check(v[key]);
const isBedOverview = (v: unknown): v is BedOverview => isRecord(v) && isRecord(v.hospital) && Array.isArray(v.holds);
const isFleet = (v: unknown): v is Fleet => isRecord(v) && listOf(isVehicle)(v.vehicles) && listOf(isRequest)(v.requests);

/* --------------------------------- doctors --------------------------------- */

export const listManagedDoctors = () => apiRequest(`${BASE}/doctors`, { method: 'GET' }, listOf(isDoctor));

export const addDoctor = (input: DoctorInput) =>
  apiRequest(`${BASE}/doctors`, { method: 'POST', ...body(input) }, withPassword('doctor', isDoctor));

export const editDoctor = (id: string, patch: DoctorPatch) =>
  apiRequest(`${BASE}/doctors/${enc(id)}`, { method: 'PATCH', ...body(patch) }, isDoctor);

export const setDoctorActive = (id: string, active: boolean) =>
  apiRequest(`${BASE}/doctors/${enc(id)}/active`, { method: 'POST', ...body({ active }) }, isDoctor);

export const createDoctorLogin = (id: string, phone: string, email: string) =>
  apiRequest(`${BASE}/doctors/${enc(id)}/login`, { method: 'POST', ...body({ phone, email }) }, withPassword('doctor', isDoctor));

/* ---------------------------------- staff ---------------------------------- */

export const listStaff = () => apiRequest(`${BASE}/staff`, { method: 'GET' }, listOf(isStaff));

export const addStaff = (input: StaffInput) =>
  apiRequest(`${BASE}/staff`, { method: 'POST', ...body(input) }, withPassword('staff', isStaff));

export const editStaff = (phone: string, patch: Partial<Omit<StaffInput, 'phone'>>) =>
  apiRequest(`${BASE}/staff/${enc(phone)}`, { method: 'PATCH', ...body(patch) }, isStaff);

export const setStaffActive = (phone: string, active: boolean) =>
  apiRequest(`${BASE}/staff/${enc(phone)}/active`, { method: 'POST', ...body({ active }) }, isStaff);

/** A new one-time password for a doctor / front desk login (signs them out everywhere). */
export const newTempPassword = (phone: string) =>
  apiRequest(`${BASE}/accounts/${enc(phone)}/temp-password`, { method: 'POST' },
    (v): v is { phone: string; tempPassword: string } => isRecord(v) && typeof v.tempPassword === 'string');

/* ----------------------------------- beds ----------------------------------- */

export const loadBedOverview = () => apiRequest(`${BASE}/beds`, { method: 'GET' }, isBedOverview);

/** PUT /v1/beds/mine: the same figures the patient bed finder shows. */
export const saveBedFigures = (bedType: ApiBedType, total: number, available: number) =>
  apiRequest('/v1/beds/mine', { method: 'PUT', ...body({ bedType, total, available }) },
    (v): v is ApiBedHospital => isRecord(v) && isRecord(v.beds));

export const releaseBedHold = (holdId: string) =>
  apiRequest(`${BASE}/beds/holds/${enc(holdId)}/release`, { method: 'POST' }, isBedOverview);

/*
 * Emergency bed bookings for the front desk and the hospital admin (backend /v1/beds/holds): active 30-minute holds
 * at the caller's own hospital. "Arrived" ends a hold and keeps the bed taken; "release" frees it.
 */
const isHold = (v: unknown): v is BedHold => isRecord(v) && typeof v.id === 'string' && typeof v.reference === 'string';

export const loadHospitalHolds = () =>
  apiRequest('/v1/beds/holds', { method: 'GET' }, (v): v is BedHold[] => Array.isArray(v) && v.every(isHold));
export const markHoldArrived = (holdId: string) =>
  apiRequest(`/v1/beds/holds/${enc(holdId)}/arrived`, { method: 'POST' }, isHold);
export const releaseHospitalHold = (holdId: string) =>
  apiRequest(`/v1/beds/holds/${enc(holdId)}/release`, { method: 'POST' }, isHold);

/* -------------------------------- ambulances -------------------------------- */

export const loadFleet = () => apiRequest(`${BASE}/ambulances`, { method: 'GET' }, isFleet);

export const addVehicle = (input: VehicleInput) =>
  apiRequest(`${BASE}/ambulances`, { method: 'POST', ...body(input) }, isVehicle);

export const editVehicle = (id: string, patch: Partial<VehicleInput>) =>
  apiRequest(`${BASE}/ambulances/${enc(id)}`, { method: 'PATCH', ...body(patch) }, isVehicle);

export const assignVehicle = (requestId: string, vehicleId: string) =>
  apiRequest(`${BASE}/ambulances/requests/${enc(requestId)}/accept`, { method: 'POST', ...body({ vehicleId }) }, isRequest);

export const finishRequest = (requestId: string) =>
  apiRequest(`${BASE}/ambulances/requests/${enc(requestId)}/done`, { method: 'POST' }, isRequest);

export const cancelRequest = (requestId: string) =>
  apiRequest(`${BASE}/ambulances/requests/${enc(requestId)}/cancel`, { method: 'POST' }, isRequest);

/* Front desk (and hospital admin): dispatch or cancel a request of their own hospital. */

/** A vehicle that can be sent now. */
export type FreeVehicle = Pick<Vehicle, 'id' | 'type' | 'plate' | 'driverName'>;
/** managed false = the hospital keeps no vehicle list: a request is dispatched without choosing a vehicle. */
export type FreeVehicles = { managed: boolean; vehicles: FreeVehicle[] };

export const loadFreeVehicles = () =>
  apiRequest('/v1/ambulances/vehicles/free', { method: 'GET' }, (v): v is FreeVehicles =>
    isRecord(v) && typeof v.managed === 'boolean' && Array.isArray(v.vehicles)
    && v.vehicles.every((x) => isRecord(x) && typeof x.id === 'string' && typeof x.plate === 'string'));

export const dispatchRequest = (requestId: string, vehicleId?: string) =>
  apiRequest(`/v1/ambulances/requests/${enc(requestId)}/dispatch`, { method: 'POST', ...body(vehicleId ? { vehicleId } : {}) }, isRequest);

export const cancelHospitalRequest = (requestId: string) =>
  apiRequest(`/v1/ambulances/requests/${enc(requestId)}/hospital-cancel`, { method: 'POST' }, isRequest);
