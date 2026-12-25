import type { Ionicons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';
import type { TranslationKey } from '../constants/i18n';
import type { RiskLevel } from './api';
import { scheduleText, type Dose } from '../utils/dose';

// Demo mode data (used when EXPO_PUBLIC_API_URL is not set). Fictional data only.

export type Localized = { en: string; bn: string };

/** Pure demo mode only (no backend): the sign-up / forgot-password code. With a backend the code comes by SMS. */
export const DEMO_OTP = '123456';

export const DEMO = {
  patient: { en: 'Ezaz', bn: 'ইজাজ' } satisfies Localized,
  hospital: {
    en: 'Dhaka Medicare Hospital, Dhanmondi',
    bn: 'ঢাকা মেডিকেয়ার হাসপাতাল, ধানমন্ডি',
  } satisfies Localized,
  chamberId: 'dhaka-medicare-hospital-dhanmondi',
  doctorId: 'doctor-farhana',
  serial: 17,
  startServing: 12,
  fee: 800,
  visitTime: { en: '10:30 AM', bn: 'সকাল ১০:৩০' } satisfies Localized,
  visitTime24: '10:30',
  /** "Now serving" advances this often until it reaches the patient's serial. */
  queueAdvanceMs: 8000,
  /** Rough minutes per patient, for the estimated wait. */
  minutesPerPatient: 5,
  /** Simulated consultation length before the prescription appears. */
  consultationMs: 2500,
};

/** Fictional staff accounts for the mock login. */
export const DEMO_STAFF = {
  doctor: { en: 'Dr. Karim', bn: 'ডা. করিম' } satisfies Localized,
  receptionist: { en: 'Mokhles', bn: 'মোখলেস' } satisfies Localized,
  hospitalAdmin: { en: 'Habibur Rahman', bn: 'হাবিবুর রহমান' } satisfies Localized,
  superAdmin: { en: 'Nusrat Jahan', bn: 'নুসরাত জাহান' } satisfies Localized,
  /** Number prefilled on the login screen so the demo can proceed with one tap. */
  phone: '1711234567',
};

/** Fictional hospitals and platform figures for the super-admin dashboard (web). */
export type DemoHospital = { id: string; name: Localized; doctors: number; patientsToday: number; approved: boolean };

export const HOSPITALS: DemoHospital[] = [
  { id: 'dhaka-medicare', name: DEMO.hospital, doctors: 4, patientsToday: 63, approved: true },
  { id: 'city-care', name: { en: 'City Care Clinic, Mirpur', bn: 'সিটি কেয়ার ক্লিনিক, মিরপুর' }, doctors: 6, patientsToday: 91, approved: true },
  { id: 'lakeside', name: { en: 'Lakeside Clinic, Chattogram', bn: 'লেকসাইড ক্লিনিক, চট্টগ্রাম' }, doctors: 2, patientsToday: 0, approved: false },
];

export const PLATFORM = { patients: 12480, aiChatsToday: 342 };

/** Fictional patients in Dr. Karim's list (front desk + doctor screens). Serial #17 is the demo patient. */
export type DemoQueuePatient = {
  serial: number;
  name: Localized;
  phone: string;
  age: number;
  /** AI pre-visit summary line (demo data; the real one would come from the AI service). */
  summary: Localized;
  checkedIn: boolean;
};

export const DEMO_QUEUE: DemoQueuePatient[] = [
  { serial: 12, name: { en: 'Rafiq Mia', bn: 'রফিক মিয়া' }, phone: '1711000012', age: 58, checkedIn: true,
    summary: { en: 'Blood pressure review · no new symptoms', bn: 'রক্তচাপ পর্যালোচনা · নতুন উপসর্গ নেই' } },
  { serial: 13, name: { en: 'Sultana Begum', bn: 'সুলতানা বেগম' }, phone: '1711000013', age: 41, checkedIn: true,
    summary: { en: 'Cough 5 days, mild fever · Low risk', bn: '৫ দিনের কাশি, হালকা জ্বর · কম ঝুঁকি' } },
  { serial: 14, name: { en: 'Jahid Hasan', bn: 'জাহিদ হাসান' }, phone: '1711000014', age: 29, checkedIn: true,
    summary: { en: 'Lower back pain 2 weeks · Low risk', bn: '২ সপ্তাহ ধরে কোমরে ব্যথা · কম ঝুঁকি' } },
  { serial: 15, name: { en: 'Mitu Akter', bn: 'মিতু আক্তার' }, phone: '1711000015', age: 24, checkedIn: true,
    summary: { en: 'Skin itching and rash · Low risk', bn: 'ত্বকে চুলকানি ও ফুসকুড়ি · কম ঝুঁকি' } },
  { serial: 16, name: { en: 'Anwar Hossain', bn: 'আনোয়ার হোসেন' }, phone: '1711000016', age: 63, checkedIn: false,
    summary: { en: 'Diabetes follow-up · sugar chart attached', bn: 'ডায়াবেটিস ফলো-আপ · সুগারের চার্ট সংযুক্ত' } },
  { serial: 17, name: DEMO.patient, phone: '1711234567', age: 34, checkedIn: false,
    summary: {
      en: 'Fever 3 days, rash · Medium risk · consider dengue / viral fever. Suggested tests: CBC, NS1.',
      bn: 'জ্বর ৩ দিন, র‍্যাশ · মাঝারি ঝুঁকি · ডেঙ্গু / ভাইরাল জ্বর বিবেচনা করুন। প্রস্তাবিত পরীক্ষা: সিবিসি, এনএস১।',
    } },
];

/* ----------------------------- Booking catalog ----------------------------- */
// Hospitals, departments and doctors for the booking wizard. All access goes through src/services/data.ts.

type IconName = ComponentProps<typeof Ionicons>['name'];

export type BedType = 'general' | 'cabin' | 'icu' | 'ccu' | 'nicu';
export const BED_TYPES: BedType[] = ['general', 'cabin', 'icu', 'ccu', 'nicu'];
/** Per bed type: total beds and free right now. total 0 = the hospital has no such unit. */
export type HospitalBeds = Record<BedType, { total: number; available: number }>;

export type Hospital = {
  id: string; name: Localized; area: Localized; address: Localized; lat: number; lng: number;
  /** Bed / ICU / NICU availability for the emergency bed finder (fictional demo figures). */
  beds?: HospitalBeds;
  emergency24h?: boolean;
  /** Emergency desk number. Only dialled when phoneVerified is true (see hospitalContacts.ts). */
  phone?: string;
  phoneVerified?: boolean;
};

export const CATALOG_HOSPITALS: Hospital[] = [
  {
    id: 'dhaka-medicare',
    name: DEMO.hospital,
    area: { en: 'Dhanmondi, Dhaka', bn: 'ধানমন্ডি, ঢাকা' },
    address: { en: 'Road 27, Dhanmondi', bn: 'রোড ২৭, ধানমন্ডি' },
    lat: 23.7465,
    lng: 90.376,
    emergency24h: true,
    beds: { general: { total: 120, available: 14 }, cabin: { total: 40, available: 3 }, icu: { total: 16, available: 2 }, ccu: { total: 10, available: 1 }, nicu: { total: 12, available: 0 } },
  },
  {
    id: 'city-care',
    name: { en: 'City Care Clinic, Mirpur', bn: 'সিটি কেয়ার ক্লিনিক, মিরপুর' },
    area: { en: 'Mirpur 10, Dhaka', bn: 'মিরপুর ১০, ঢাকা' },
    address: { en: 'Section 10, Mirpur', bn: 'সেকশন ১০, মিরপুর' },
    lat: 23.8069,
    lng: 90.3687,
    emergency24h: true,
    beds: { general: { total: 60, available: 9 }, cabin: { total: 20, available: 5 }, icu: { total: 6, available: 0 }, ccu: { total: 0, available: 0 }, nicu: { total: 8, available: 3 } },
  },
  {
    id: 'niramoy',
    name: { en: 'Niramoy Health Centre, Mohammadpur', bn: 'নিরাময় হেলথ সেন্টার, মোহাম্মদপুর' },
    area: { en: 'Mohammadpur, Dhaka', bn: 'মোহাম্মদপুর, ঢাকা' },
    address: { en: 'Town Hall Road, Mohammadpur', bn: 'টাউন হল রোড, মোহাম্মদপুর' },
    lat: 23.764,
    lng: 90.3586,
    emergency24h: true,
    beds: { general: { total: 45, available: 6 }, cabin: { total: 12, available: 2 }, icu: { total: 4, available: 1 }, ccu: { total: 0, available: 0 }, nicu: { total: 0, available: 0 } },
  },
  {
    // A real hospital (name and address are real); its doctors, fees and bed figures are fictional demo data.
    id: 'birdem',
    name: { en: 'BIRDEM General Hospital, Shahbag', bn: 'বারডেম জেনারেল হাসপাতাল, শাহবাগ' },
    area: { en: 'Shahbag, Dhaka', bn: 'শাহবাগ, ঢাকা' },
    address: { en: '122 Kazi Nazrul Islam Avenue, Shahbag', bn: '১২২ কাজী নজরুল ইসলাম এভিনিউ, শাহবাগ' },
    lat: 23.7386,
    lng: 90.396,
    emergency24h: true,
    beds: { general: { total: 300, available: 21 }, cabin: { total: 80, available: 6 }, icu: { total: 20, available: 2 }, ccu: { total: 12, available: 1 }, nicu: { total: 0, available: 0 } },
  },
];

export type Department = { id: string; name: Localized; icon: IconName };

export const DEPARTMENTS: Department[] = [
  { id: 'medicine', name: { en: 'Medicine', bn: 'মেডিসিন' }, icon: 'medkit-outline' },
  { id: 'cardiology', name: { en: 'Cardiology', bn: 'হৃদরোগ' }, icon: 'heart-outline' },
  { id: 'gynaecology', name: { en: 'Gynaecology', bn: 'গাইনি' }, icon: 'flower-outline' },
  { id: 'paediatrics', name: { en: 'Paediatrics', bn: 'শিশু' }, icon: 'happy-outline' },
  { id: 'dermatology', name: { en: 'Dermatology', bn: 'চর্মরোগ' }, icon: 'hand-left-outline' },
  { id: 'orthopaedics', name: { en: 'Orthopaedics', bn: 'অর্থোপেডিক্স' }, icon: 'body-outline' },
  { id: 'psychiatry', name: { en: 'Psychiatry', bn: 'মানসিক স্বাস্থ্য' }, icon: 'leaf-outline' },
];

export type Chamber = {
  hospitalId: string;
  chamberId: string;
  room: Localized;
  days: Localized;
  /** Days the chamber is open, as Date#getDay() numbers (0 = Sunday). */
  weekdays: number[];
};

export type DemoDoctor = {
  id: string;
  name: Localized;
  initials: Localized;
  /** e.g. "Medicine Specialist" */
  specialty: Localized;
  degrees: Localized;
  rating: number;
  fee: number;
  hospitalId: string;
  departmentId: string;
  chambers: Chamber[];
  /** Visiting times, 24h "HH:mm". */
  slotTimes: string[];
  /** Summary for list cards. */
  nextSlot: Localized;
  slots: number;
};

const MORNING = ['10:00', '10:30', '11:00', '11:30', '12:00', '12:30'];
const EVENING = ['17:00', '17:30', '18:00', '18:30', '19:00', '19:30'];

const DAYS_SAT_THU: Localized = { en: 'Sat – Thu', bn: 'শনি – বৃহ' };
const DAYS_SUN_THU: Localized = { en: 'Sun – Thu', bn: 'রবি – বৃহ' };
/** For now every doctor sees patients every day (same as the backend); the per-doctor days stay in the specs. */
const EVERY_DAY = { days: { en: 'Every day', bn: 'প্রতিদিন' } satisfies Localized, weekdays: [0, 1, 2, 3, 4, 5, 6] };

type DoctorSpec = {
  id: string; en: string; bn: string; init: [string, string]; dept: string; hospital: string;
  degEn: string; degBn: string; rating: number; fee: number;
  room: [string, string]; days: Localized; times: string[];
};

const SPECIALTY_SUFFIX: Record<string, Localized> = {
  medicine: { en: 'Medicine Specialist', bn: 'মেডিসিন বিশেষজ্ঞ' },
  cardiology: { en: 'Cardiology Specialist', bn: 'হৃদরোগ বিশেষজ্ঞ' },
  gynaecology: { en: 'Gynaecologist', bn: 'গাইনি বিশেষজ্ঞ' },
  paediatrics: { en: 'Child Specialist', bn: 'শিশু বিশেষজ্ঞ' },
  dermatology: { en: 'Skin Specialist', bn: 'চর্মরোগ বিশেষজ্ঞ' },
  orthopaedics: { en: 'Orthopaedic Surgeon', bn: 'অর্থোপেডিক সার্জন' },
  psychiatry: { en: 'Psychiatrist', bn: 'মানসিক রোগ বিশেষজ্ঞ' },
};

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

/** "10:30" → { en: "10:30 AM", bn: "সকাল ১০:৩০" } */
export function timeLabel(time: string): Localized {
  const [h, m] = time.split(':').map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const bnDigits = '০১২৩৪৫৬৭৮৯';
  const bnNum = (value: string) => value.replace(/\d/g, (d) => bnDigits[Number(d)]);
  const period = h < 5 ? 'ভোর' : h < 12 ? 'সকাল' : h < 16 ? 'দুপুর' : h < 18 ? 'বিকাল' : h < 20 ? 'সন্ধ্যা' : 'রাত';
  return {
    en: `${h12}:${pad2(m)} ${h < 12 ? 'AM' : 'PM'}`,
    bn: `${period} ${bnNum(`${h12}:${pad2(m)}`)}`,
  };
}

const DOCTOR_SPECS: DoctorSpec[] = [
  { id: DEMO.doctorId, en: 'Dr. Karim', bn: 'ডা. করিম', init: ['K', 'ক'], dept: 'medicine', hospital: 'dhaka-medicare',
    degEn: 'MBBS, FCPS (Medicine)', degBn: 'এমবিবিএস, এফসিপিএস (মেডিসিন)', rating: 4.9, fee: DEMO.fee,
    room: ['Room 304', 'রুম ৩০৪'], days: DAYS_SAT_THU, times: ['10:30', '11:00', '11:30', '12:00'] },
  { id: 'doctor-imran', en: 'Dr. Imran Hossain', bn: 'ডা. ইমরান হোসেন', init: ['IH', 'ই'], dept: 'medicine', hospital: 'city-care',
    degEn: 'MBBS, MD (Medicine)', degBn: 'এমবিবিএস, এমডি (মেডিসিন)', rating: 4.7, fee: 600,
    room: ['Room 12', 'রুম ১২'], days: DAYS_SUN_THU, times: EVENING },
  { id: 'doctor-shirin', en: 'Dr. Shirin Sultana', bn: 'ডা. শিরিন সুলতানা', init: ['SS', 'শি'], dept: 'medicine', hospital: 'niramoy',
    degEn: 'MBBS, BCS (Health)', degBn: 'এমবিবিএস, বিসিএস (স্বাস্থ্য)', rating: 4.6, fee: 500,
    room: ['Room 5', 'রুম ৫'], days: DAYS_SAT_THU, times: MORNING },

  { id: 'doctor-tanvir', en: 'Dr. Tanvir Karim', bn: 'ডা. তানভীর করিম', init: ['TK', 'তা'], dept: 'cardiology', hospital: 'dhaka-medicare',
    degEn: 'MBBS, MD (Cardiology)', degBn: 'এমবিবিএস, এমডি (কার্ডিওলজি)', rating: 4.8, fee: 1000,
    room: ['Room 410', 'রুম ৪১০'], days: DAYS_SAT_THU, times: ['12:00', '12:30', '13:00', '13:30'] },
  { id: 'doctor-aminul', en: 'Dr. Aminul Islam', bn: 'ডা. আমিনুল ইসলাম', init: ['AI', 'আ'], dept: 'cardiology', hospital: 'city-care',
    degEn: 'MBBS, FCPS (Cardiology)', degBn: 'এমবিবিএস, এফসিপিএস (কার্ডিওলজি)', rating: 4.8, fee: 1200,
    room: ['Room 21', 'রুম ২১'], days: DAYS_SUN_THU, times: EVENING },

  { id: 'doctor-nusrat', en: 'Dr. Nusrat Jahan', bn: 'ডা. নুসরাত জাহান', init: ['NJ', 'নু'], dept: 'gynaecology', hospital: 'dhaka-medicare',
    degEn: 'MBBS, FCPS (Gynaecology)', degBn: 'এমবিবিএস, এফসিপিএস (গাইনি)', rating: 4.9, fee: 900,
    room: ['Room 215', 'রুম ২১৫'], days: DAYS_SAT_THU, times: MORNING },
  { id: 'doctor-rokeya', en: 'Dr. Rokeya Begum', bn: 'ডা. রোকেয়া বেগম', init: ['RB', 'রো'], dept: 'gynaecology', hospital: 'niramoy',
    degEn: 'MBBS, DGO', degBn: 'এমবিবিএস, ডিজিও', rating: 4.7, fee: 700,
    room: ['Room 8', 'রুম ৮'], days: DAYS_SAT_THU, times: EVENING },

  { id: 'doctor-mahbub', en: 'Dr. Mahbub Alam', bn: 'ডা. মাহবুব আলম', init: ['MA', 'মা'], dept: 'paediatrics', hospital: 'city-care',
    degEn: 'MBBS, DCH', degBn: 'এমবিবিএস, ডিসিএইচ', rating: 4.8, fee: 700,
    room: ['Room 15', 'রুম ১৫'], days: DAYS_SAT_THU, times: MORNING },
  { id: 'doctor-tasnim', en: 'Dr. Tasnim Rahman', bn: 'ডা. তাসনিম রহমান', init: ['TR', 'তা'], dept: 'paediatrics', hospital: 'dhaka-medicare',
    degEn: 'MBBS, FCPS (Paediatrics)', degBn: 'এমবিবিএস, এফসিপিএস (শিশু)', rating: 4.9, fee: 800,
    room: ['Room 118', 'রুম ১১৮'], days: DAYS_SUN_THU, times: EVENING },
  { id: 'doctor-sabbir', en: 'Dr. Sabbir Ahmed', bn: 'ডা. সাব্বির আহমেদ', init: ['SA', 'সা'], dept: 'paediatrics', hospital: 'niramoy',
    degEn: 'MBBS, DCH', degBn: 'এমবিবিএস, ডিসিএইচ', rating: 4.5, fee: 500,
    room: ['Room 3', 'রুম ৩'], days: DAYS_SAT_THU, times: MORNING },

  { id: 'doctor-lamia', en: 'Dr. Lamia Haque', bn: 'ডা. লামিয়া হক', init: ['LH', 'লা'], dept: 'dermatology', hospital: 'city-care',
    degEn: 'MBBS, MD (Dermatology)', degBn: 'এমবিবিএস, এমডি (চর্মরোগ)', rating: 4.8, fee: 800,
    room: ['Room 30', 'রুম ৩০'], days: DAYS_SUN_THU, times: EVENING },
  { id: 'doctor-arif', en: 'Dr. Arif Chowdhury', bn: 'ডা. আরিফ চৌধুরী', init: ['AC', 'আ'], dept: 'dermatology', hospital: 'dhaka-medicare',
    degEn: 'MBBS, DDV', degBn: 'এমবিবিএস, ডিডিভি', rating: 4.6, fee: 900,
    room: ['Room 207', 'রুম ২০৭'], days: DAYS_SAT_THU, times: MORNING },

  { id: 'doctor-kamrul', en: 'Dr. Kamrul Hasan', bn: 'ডা. কামরুল হাসান', init: ['KH', 'কা'], dept: 'orthopaedics', hospital: 'dhaka-medicare',
    degEn: 'MBBS, MS (Orthopaedics)', degBn: 'এমবিবিএস, এমএস (অর্থোপেডিক্স)', rating: 4.8, fee: 1000,
    room: ['Room 502', 'রুম ৫০২'], days: DAYS_SAT_THU, times: EVENING },
  { id: 'doctor-delwar', en: 'Dr. Delwar Hossain', bn: 'ডা. দেলোয়ার হোসেন', init: ['DH', 'দে'], dept: 'orthopaedics', hospital: 'niramoy',
    degEn: 'MBBS, D-Ortho', degBn: 'এমবিবিএস, ডি-অর্থো', rating: 4.5, fee: 600,
    room: ['Room 9', 'রুম ৯'], days: DAYS_SAT_THU, times: MORNING },
  { id: 'doctor-mizanur', en: 'Dr. Mizanur Rahman', bn: 'ডা. মিজানুর রহমান', init: ['MR', 'মি'], dept: 'orthopaedics', hospital: 'city-care',
    degEn: 'MBBS, FCPS (Orthopaedics)', degBn: 'এমবিবিএস, এফসিপিএস (অর্থোপেডিক্স)', rating: 4.7, fee: 900,
    room: ['Room 40', 'রুম ৪০'], days: DAYS_SUN_THU, times: EVENING },

  { id: 'doctor-nazia', en: 'Dr. Nazia Karim', bn: 'ডা. নাজিয়া করিম', init: ['NK', 'না'], dept: 'psychiatry', hospital: 'dhaka-medicare',
    degEn: 'MBBS, FCPS (Psychiatry)', degBn: 'এমবিবিএস, এফসিপিএস (মনোরোগ)', rating: 4.8, fee: 1000,
    room: ['Room 312', 'রুম ৩১২'], days: DAYS_SUN_THU, times: EVENING },
  { id: 'doctor-rafiq', en: 'Dr. Rafiqul Bari', bn: 'ডা. রফিকুল বারী', init: ['RB', 'র'], dept: 'psychiatry', hospital: 'niramoy',
    degEn: 'MBBS, MD (Psychiatry)', degBn: 'এমবিবিএস, এমডি (মনোরোগ)', rating: 4.6, fee: 700,
    room: ['Room 11', 'রুম ১১'], days: DAYS_SAT_THU, times: MORNING },

  // BIRDEM (fictional doctors).
  { id: 'doctor-rehana', en: 'Dr. Rehana Parvin', bn: 'ডা. রেহানা পারভীন', init: ['RP', 'রে'], dept: 'medicine', hospital: 'birdem',
    degEn: 'MBBS, FCPS (Medicine), CCD (Diabetology)', degBn: 'এমবিবিএস, এফসিপিএস (মেডিসিন), সিসিডি (ডায়াবেটোলজি)', rating: 4.8, fee: 1000,
    room: ['Room 610', 'রুম ৬১০'], days: DAYS_SAT_THU, times: MORNING },
  { id: 'doctor-saiful', en: 'Dr. Saiful Islam', bn: 'ডা. সাইফুল ইসলাম', init: ['SI', 'সা'], dept: 'cardiology', hospital: 'birdem',
    degEn: 'MBBS, MD (Cardiology)', degBn: 'এমবিবিএস, এমডি (কার্ডিওলজি)', rating: 4.7, fee: 1200,
    room: ['Room 714', 'রুম ৭১৪'], days: DAYS_SUN_THU, times: EVENING },
  { id: 'doctor-farida', en: 'Dr. Farida Yasmin', bn: 'ডা. ফরিদা ইয়াসমিন', init: ['FY', 'ফ'], dept: 'gynaecology', hospital: 'birdem',
    degEn: 'MBBS, FCPS (Gynaecology)', degBn: 'এমবিবিএস, এফসিপিএস (গাইনি)', rating: 4.8, fee: 1000,
    room: ['Room 518', 'রুম ৫১৮'], days: DAYS_SAT_THU, times: MORNING },
];

export const doctors: DemoDoctor[] = DOCTOR_SPECS.map((spec) => ({
  id: spec.id,
  name: { en: spec.en, bn: spec.bn },
  initials: { en: spec.init[0], bn: spec.init[1] },
  specialty: SPECIALTY_SUFFIX[spec.dept],
  degrees: { en: spec.degEn, bn: spec.degBn },
  rating: spec.rating,
  fee: spec.fee,
  hospitalId: spec.hospital,
  departmentId: spec.dept,
  chambers: [{
    hospitalId: spec.hospital,
    // The demo doctor keeps the chamber id the backend already knows.
    chamberId: spec.id === DEMO.doctorId ? DEMO.chamberId : `${spec.hospital}-${spec.id}`,
    room: { en: spec.room[0], bn: spec.room[1] },
    // spec.days is the doctor's own schedule (Sat–Thu [6,0,1,2,3,4] / Sun–Thu [0,1,2,3,4]) for when this goes back.
    ...EVERY_DAY,
  }],
  slotTimes: spec.times,
  nextSlot: timeLabel(spec.times[0]),
  slots: spec.times.length,
}));

export function findDoctor(id?: string): DemoDoctor {
  return doctors.find((doctor) => doctor.id === id) ?? doctors[0];
}

export function findHospital(id?: string): Hospital {
  return CATALOG_HOSPITALS.find((hospital) => hospital.id === id) ?? CATALOG_HOSPITALS[0];
}

export function findDepartment(id?: string): Department | undefined {
  return DEPARTMENTS.find((department) => department.id === id);
}

function hashString(text: string): number {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  return hash;
}

export type Slot = { time: string; label: Localized; available: boolean };

/** Deterministic mock availability: about a quarter of the slots are already taken. */
export function mockSlots(doctor: DemoDoctor, isoDate: string, takenByMe: string[] = []): Slot[] {
  return doctor.slotTimes.map((time) => {
    const demoSlot = doctor.id === DEMO.doctorId && time === DEMO.visitTime24;
    const booked = !demoSlot && hashString(`${doctor.id}|${isoDate}|${time}`) % 4 === 0;
    return { time, label: timeLabel(time), available: !booked && !takenByMe.includes(time) };
  });
}

/** Serial number for a new booking. The demo story always gets #17. */
export function mockSerial(doctor: DemoDoctor, isoDate: string, time: string): number {
  if (doctor.id === DEMO.doctorId && time === DEMO.visitTime24) return DEMO.serial;
  const index = Math.max(0, doctor.slotTimes.indexOf(time));
  return 6 + index * 3 + (hashString(`${doctor.id}|${isoDate}|${time}`) % 3);
}

export const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/* ---------------------------------- AI chat --------------------------------- */

export type MockAssistantReply = {
  textKey: TranslationKey;
  risk?: RiskLevel;
  requiresUrgentCare?: boolean;
  specialtyKey?: TranslationKey;
  sourceKeys?: TranslationKey[];
};

const RED_FLAGS = [
  'chest pain', 'trouble breathing', 'difficulty breathing', "can't breathe", 'unconscious',
  'seizure', 'severe bleeding', 'fainted',
  'বুকে ব্যথা', 'শ্বাসকষ্ট', 'শ্বাস নিতে', 'অজ্ঞান', 'খিঁচুনি', 'প্রচুর রক্ত',
];

/** Demo mode: the message has a warning sign (the backend uses its own rules, backend/app/redflags.py). */
export function hasDemoRedFlag(message: string): boolean {
  const lower = message.toLowerCase();
  return RED_FLAGS.some((flag) => lower.includes(flag));
}

/**
 * Scripted replies for the demo:
 * red flag → emergency (999) · 1st message → ask temperature · afterwards → Medium risk.
 */
export function mockAssistantReply(message: string, userMessageCount: number): MockAssistantReply {
  if (hasDemoRedFlag(message)) {
    return { textKey: 'aiRedFlagReply', risk: 'emergency', requiresUrgentCare: true };
  }
  if (userMessageCount <= 1) {
    return { textKey: 'aiAskTemperature' };
  }
  return {
    textKey: 'aiMediumReply',
    risk: 'moderate',
    requiresUrgentCare: false,
    specialtyKey: 'specialtyMedicine',
    sourceKeys: ['sourceDghsDengue'],
  };
}

/* ------------------- Prescription, pharmacies, lab reports ------------------- */
/* Pure demo mode only (no backend): the same shapes the API returns (see services/care.ts). */

export type DemoMedicine = { id: string; name: Localized; schedule: Localized; days: number; dose: Dose | null };

/** One medicine line the doctor writes: a catalog id, or a typed name for a medicine not in the list. */
export type RxItemInput = { id: string; name: string; dose: Dose | null; days: number; note: string | Localized };

const med = (id: string, name: Localized, dose: Dose | null, days: number, note: Localized | null = null): DemoMedicine => ({
  id, name, dose, days, schedule: scheduleText(dose, days, note),
});

/** Medicines a doctor can prescribe, with their usual dose (backend: GET /v1/medicines). */
export const MEDICINES: DemoMedicine[] = [
  med('paracetamol', { en: 'Paracetamol 500 mg', bn: 'প্যারাসিটামল ৫০০ মি.গ্রা.' }, { morning: 1, noon: 1, night: 1, meal: 'after' }, 5),
  med('ors', { en: 'ORS saline', bn: 'ওআরএস স্যালাইন' }, null, 3, { en: '6 times a day', bn: 'দিনে ৬ বার' }),
  med('cetirizine', { en: 'Cetirizine 10 mg', bn: 'সেটিরিজিন ১০ মি.গ্রা.' }, { morning: 0, noon: 0, night: 1, meal: 'after' }, 7),
  med('omeprazole', { en: 'Omeprazole 20 mg', bn: 'ওমিপ্রাজল ২০ মি.গ্রা.' }, { morning: 1, noon: 0, night: 0, meal: 'before' }, 14),
  med('amoxicillin', { en: 'Amoxicillin 500 mg', bn: 'অ্যামোক্সিসিলিন ৫০০ মি.গ্রা.' }, { morning: 1, noon: 1, night: 1, meal: 'after' }, 7),
  med('metformin', { en: 'Metformin 500 mg', bn: 'মেটফরমিন ৫০০ মি.গ্রা.' }, { morning: 1, noon: 0, night: 1, meal: 'after' }, 30),
];

export const TESTS = ['CBC', 'NS1', 'Urine R/E', 'Blood sugar', 'Lipid profile', 'Chest X-ray'];

/** The demo patient's prescription (the doctor can replace it from the consultation screen). */
export const prescription = {
  diagnosis: { en: 'Suspected dengue fever', bn: 'সন্দেহজনক ডেঙ্গু জ্বর' } satisfies Localized,
  items: [
    { id: 'paracetamol', name: '', dose: { morning: 1, noon: 1, night: 1, meal: 'after' }, days: 5, note: { en: 'When fever is over 100°F', bn: 'জ্বর ১০০°F-এর বেশি হলে' } },
    { id: 'ors', name: '', dose: null, days: 3, note: { en: '6 times a day', bn: 'দিনে ৬ বার' } },
    { id: 'cetirizine', name: '', dose: { morning: 0, noon: 0, night: 1, meal: 'after' }, days: 7, note: '' },
  ] satisfies RxItemInput[],
  tests: ['CBC', 'NS1'],
  /** Follow-up is this many days after the visit. */
  followUpInDays: 3,
};

/** Price (৳) of each medicine a pharmacy has in stock; a missing medicine is out of stock there. */
export type DemoPharmacy = { id: string; name: Localized; detail: Localized; stock: Record<string, number> };

export const pharmacies: DemoPharmacy[] = [
  {
    id: 'hospital',
    name: { en: 'Hospital Pharmacy', bn: 'হাসপাতাল ফার্মেসি' },
    detail: { en: 'Dhaka Medicare · Same building', bn: 'ঢাকা মেডিকেয়ার · একই ভবনে' },
    stock: { paracetamol: 60, ors: 150, cetirizine: 75, omeprazole: 120, amoxicillin: 210, metformin: 180 },
  },
  {
    id: 'rahman',
    name: { en: 'Rahman Pharmacy, Dhanmondi', bn: 'রহমান ফার্মেসি, ধানমন্ডি' },
    detail: { en: '0.6 km · Open until 11 PM', bn: '০.৬ কি.মি. · খোলা রাত ১১টা পর্যন্ত' },
    stock: { paracetamol: 50, ors: 140, cetirizine: 70, omeprazole: 110, amoxicillin: 200 },
  },
  {
    id: 'seba',
    name: { en: 'Seba Pharmacy, Kalabagan', bn: 'সেবা ফার্মেসি, কলাবাগান' },
    detail: { en: '1.4 km · Open until 10 PM', bn: '১.৪ কি.মি. · খোলা রাত ১০টা পর্যন্ত' },
    stock: { paracetamol: 45, ors: 145, metformin: 170 },
  },
];

export type ReportStatus = 'low' | 'normal' | 'high' | 'positive' | 'negative';
export type DemoReportRow = {
  id: string;
  test: Localized;
  /** Numeric result, or null when the result is text (resultText). */
  result: number | null;
  resultText: Localized | null;
  normal: Localized;
  status: ReportStatus;
};

/** The demo patient's two lab reports: an older normal CBC and the latest CBC + NS1 (dated from today). */
export function demoReports(latestDate: string) {
  return [
    {
      id: 'report-demo-2', lab: 'Niramoy Diagnostics', title: { en: 'CBC & NS1 report', bn: 'সিবিসি ও এনএস১ রিপোর্ট' },
      date: latestDate, viewed: false, sharedWithDoctorId: null as string | null,
      summary: {
        en: 'Platelets are a little low (95,000). This can happen in dengue. Drink plenty of fluids — your doctor will review this report.',
        bn: 'প্লেটলেট কিছুটা কম (৯৫,০০০)। ডেঙ্গুতে এমন হতে পারে। প্রচুর পানি পান করুন — ডাক্তার রিপোর্টটি দেখবেন।',
      } as Localized | null,
      rows: [
        { id: 'platelets', test: { en: 'Platelets', bn: 'প্লেটলেট' }, result: 95000, resultText: null, normal: { en: '1.5–4.5 lakh', bn: '১.৫–৪.৫ লাখ' }, status: 'low' },
        { id: 'wbc', test: { en: 'WBC', bn: 'ডব্লিউবিসি' }, result: 3800, resultText: null, normal: { en: '4,000–11,000', bn: '৪,০০০–১১,০০০' }, status: 'low' },
        { id: 'hb', test: { en: 'Hemoglobin', bn: 'হিমোগ্লোবিন' }, result: 13.8, resultText: null, normal: { en: '13–17 g/dL', bn: '১৩–১৭ g/dL' }, status: 'normal' },
        { id: 'ns1', test: { en: 'NS1 antigen', bn: 'এনএস১ অ্যান্টিজেন' }, result: null, resultText: { en: 'Positive', bn: 'পজিটিভ' }, normal: { en: 'Negative', bn: 'নেগেটিভ' }, status: 'positive' },
      ] satisfies DemoReportRow[] as DemoReportRow[],
    },
    {
      id: 'report-demo-1', lab: 'Niramoy Diagnostics', title: { en: 'CBC report', bn: 'সিবিসি রিপোর্ট' },
      date: '2026-03-14', viewed: true, sharedWithDoctorId: null as string | null,
      summary: { en: 'All results are in the normal range.', bn: 'সব ফলাফল স্বাভাবিক সীমার মধ্যে আছে।' } as Localized | null,
      rows: [
        { id: 'platelets', test: { en: 'Platelets', bn: 'প্লেটলেট' }, result: 180000, resultText: null, normal: { en: '1.5–4.5 lakh', bn: '১.৫–৪.৫ লাখ' }, status: 'normal' },
        { id: 'wbc', test: { en: 'WBC', bn: 'ডব্লিউবিসি' }, result: 6500, resultText: null, normal: { en: '4,000–11,000', bn: '৪,০০০–১১,০০০' }, status: 'normal' },
      ] satisfies DemoReportRow[] as DemoReportRow[],
    },
  ];
}

/* Check-in form settings (CHECKIN, checkinSymptoms) moved to src/constants/clinical.ts: they are not demo data. */

/** Maps an AI "suggested specialty" (any language) to a department id; undefined when unknown. */
export function matchDepartment(text?: string | null): string | undefined {
  if (!text) return undefined;
  const lower = text.toLowerCase();
  const rules: [string, string[]][] = [
    ['psychiatry', ['psychiat', 'mental', 'মানসিক', 'মনোরোগ']],
    ['cardiology', ['cardio', 'heart', 'হৃদ']],
    ['gynaecology', ['gyn', 'obstet', 'গাইনি', 'প্রসূতি']],
    ['paediatrics', ['paed', 'pediat', 'child', 'শিশু']],
    ['dermatology', ['derm', 'skin', 'চর্ম', 'ত্বক']],
    ['orthopaedics', ['ortho', 'bone', 'অর্থো', 'হাড়']],
    ['medicine', ['medicine', 'physician', 'general', 'মেডিসিন']],
  ];
  return rules.find(([, words]) => words.some((word) => lower.includes(word)))?.[0];
}
