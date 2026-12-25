import type { Hospital } from './mock';

/**
 * Made-up numbers for the fictional demo hospitals. They start with 00000 so they can never reach anyone, and the
 * app never dials them: they only show where the number will be. BIRDEM is a real hospital, so it gets none.
 */
const DEMO_NUMBERS: Record<string, string> = {
  'dhaka-medicare': '00000-000101',
  'city-care': '00000-000102',
  niramoy: '00000-000103',
};

export type HospitalContact =
  /** Checked with the hospital: the Call button really dials it. */
  | { kind: 'verified'; number: string }
  | { kind: 'demo'; number: string }
  | { kind: 'none' };

/** Only a number stored with `phoneVerified: true` may be dialled in an emergency. */
export function hospitalContact(hospital: Hospital): HospitalContact {
  if (hospital.phone && hospital.phoneVerified) return { kind: 'verified', number: hospital.phone };
  const demo = DEMO_NUMBERS[hospital.id];
  return demo ? { kind: 'demo', number: demo } : { kind: 'none' };
}
