# Mock / demo data audit — ShuShastho

Branch `ai-accuracy`, diagnosis only. No code was changed.
The step 1 fix (branch `fix-1-api-reliability`) is described at the end, including the TODO lists.
Scope: the deployed app in root `src/` (root `vercel.json` builds it with `npx expo export -p web`) and `backend/`.
`Frontend/` is an older, diverged copy of the app (commit `c6b1108`). It is not built or deployed and is not covered here.

Env variables (names only; values not shown):
- root `.env` defines `EXPO_PUBLIC_API_URL`.
- `backend/.env` defines `MONGODB_URI`, `GEMINI_API_KEY` and `EXPO_PUBLIC_API_URL`.
- Both files are gitignored and have never been committed.

---

## 1. Sources of mock data

### 1.1 `src/services/mock.ts` (the main source; the header comment says "used when EXPO_PUBLIC_API_URL is not set", but most of it is used always)

| Lines | Export | What it holds |
|---|---|---|
| 11 | `DEMO_OTP` | `'123456'`: every OTP step (sign-up, forgot password) |
| 13–32 | `DEMO` | Patient Rahim Uddin, Dhaka Medicare Hospital, `doctorId 'doctor-farhana'`, `serial 17`, `startServing 12`, fee 800, visit time 10:30 AM, queue tick 8 s, 5 min/patient, consult 2.5 s |
| 35–43 | `DEMO_STAFF` | Names for doctor / receptionist / pharmacist / hospital admin / super admin, plus a prefilled phone |
| 48–52, 54 | `HOSPITALS`, `PLATFORM` | Super-admin dashboard: 3 hospitals with doctor/patient counts, 12,480 patients, 342 AI chats |
| 67–83 | `DEMO_QUEUE` | Dr. Farhana's queue #12–#17 (Rafiq, Sultana, Jahid, Mitu, Anwar, Rahim) with AI summaries; #17 = "Fever 3 days, rash · dengue…" |
| 92–117 | `CATALOG_HOSPITALS` | 3 hospitals (Dhaka Medicare, City Care, Niramoy) with coordinates |
| 121–128 | `DEPARTMENTS` | 6 departments |
| 198–272 | `DOCTOR_SPECS` → `doctors` | **15 doctors** with fee, rating, room, weekdays, slot times; chamberId `${hospital}-${id}`, except Farhana's `dhaka-medicare-hospital-dhanmondi` |
| 274–276 | `findDoctor` | **An unknown id falls back to `doctors[0]` (Farhana)** |
| 295–301 | `mockSlots` | Deterministic fake availability (about 1/4 of slots "taken" by a hash) |
| 304–308 | `mockSerial` | Fake serial; Farhana at 10:30 always gives #17 |
| 322–347 | `RED_FLAGS`, `mockAssistantReply` | Scripted AI: red flag → emergency; message 1 → ask temperature; **message 2+ → always "fever 3 days and a rash … dengue, CBC + NS1, Medicine"** |
| 351–360 | `mockCreateAppointment` | Dead code (not imported anywhere) |
| 366–389 | `prescription` | Rx "Suspected dengue fever": Paracetamol, ORS, Cetirizine; tests CBC, NS1 |
| 401–424 | `pharmacies` | 3 pharmacies with price and stock |
| 434–475 | `report` | CBC/NS1 report (Niramoy Diagnostics), platelets 95,000, NS1 positive, history Mar→Nov 2026 |
| 479–494 | `CHECKIN`, `checkinSymptoms` | Recovery check-in: day 2 of 5, temperature limits, 4 symptoms |
| 498–501 | `sosHospitals` | 2 hospitals on the SOS screen (via i18n keys) |

### 1.2 `src/services/data.ts` (device-local "database")

| Lines | What |
|---|---|
| 130–131 | AsyncStorage keys `shushastho.users` and `shushastho.appointments`. **Device-wide, not per user.** |
| 134, 137–161 | `DEMO_PASSWORD = 'demo123'` and `DEMO_ACCOUNTS`: 6 fictional accounts, phones 01711000001–006 |
| 180–194 | `readUsers()` writes the demo accounts into device storage on first read |
| 48–77 | `getHospitals` / `getDepartments` / `getDoctors` / `getSlots`: **return mock arrays only; no API call** |
| 519–543 | `demoAppointment()`: Rahim Uddin · Dr. Farhana · #17, **always dated today** |
| 546–550 | `getMyAppointments()`: **puts `demoAppointment()` first unless it was cancelled** |

### 1.3 Other frontend files with hard-coded demo content

- `src/context/QueueContext.tsx:35-41`: the initial queue state is Farhana / serial 17 / now serving 12.
- `src/context/DeskContext.tsx:44`: the initial desk list is `DEMO_QUEUE`.
- `src/context/JourneyContext.tsx:44-53`, `78-82`: the patient journey (Rx, pharmacy status, report, check-in) is in-memory and starts from mock `prescription`.
- `src/app/(tabs)/records.tsx:53-61`, `67-107`: the timeline items, times and day offsets are hard-coded; the doctor is always `DEMO.doctorId`.
- `src/constants/i18n.ts` strings that contain demo data:
  - EN: `greeting` "Good morning, Rahim" (9), `aiMediumReply` (62), `patientName` (203), `caseDengue` (242), `reportSummary` (263), `ciName` "Mr. Rahim" (284), `ciAlertBody` "Dr. Farhana Ahmed will review…" (298), `hospitalOne/Two` + meta "ICU 2 free" (312–315), `aiPreVisitText` (391).
  - BN: the same keys at 625, 677, 813–815, 851, 872, 893, 907, 921–924 and 1000.
- `src/utils/payment.ts:20`: fake `DEMO-BK-…` transaction ids (intended; no real payments).

### 1.4 Backend
See §5.

---

## 2. Where mock data is used in the frontend

Labels:
- **ALWAYS MOCK**: never reads the API.
- **FALLBACK ON ERROR**: uses the API, then mock data on failure or timeout.
- **FLAG-CONTROLLED**: depends on `EXPO_PUBLIC_API_URL` and/or the global `offline` flag.
- **INITIAL PLACEHOLDER**: mock data shown until the API answers.

| Consumer | Mock used | Condition | Label |
|---|---|---|---|
| `_layout.tsx:16` `initDemoAuth()` | backend `/v1/auth/demo-login` token per role | whenever no real session token is set | FLAG-CONTROLLED |
| `QueueContext` (`:35-41`, `:55-63`) | Farhana #17, now serving 12, `setInterval` +1 every 8 s | always the initial state; the timer runs whenever `remote` is null (no backend, poll failed, or right after `bookSerial`, which sets `remote=null`) | INITIAL PLACEHOLDER + FALLBACK ON ERROR |
| `QueueContext.refresh` (`:65-76`) | — | **any** fetch error, including a 404 for an unseeded doctor, sets `remote=null` and `offline=true`, so the app reverts to the timer | FALLBACK ON ERROR |
| `DeskContext` (`:44`, `:59-81`) | `DEMO_QUEUE` list | used whenever `remote` is null; local walk-ins are always appended | INITIAL PLACEHOLDER + FALLBACK ON ERROR |
| `DeskContext` (`:97-100`) | payment default `DEMO.fee` | items without payment | ALWAYS MOCK default |
| `JourneyContext` | `prescription` | always | ALWAYS MOCK |
| `hooks/usePolling.ts` `useDoctors` (`:32-52`) | mock `doctors` | initial value; on success it **only overlays server fields onto mock doctors with the same id; server-only doctors are dropped (`:42-43`)**; on error stays mock | INITIAL PLACEHOLDER + FALLBACK ON ERROR (mock list is the master) |
| `useEmergencyAlerts` | — (empty list) | no backend or error | FLAG-CONTROLLED |
| `(tabs)/index.tsx` Home | `findDoctor(queue.doctorId)`, `DEMO.visitTime` (`:59`), `queue.serial` | always; a brand-new user sees **Dr. Farhana · 10:30 AM · #17** | ALWAYS MOCK (via queue placeholder) |
| `(tabs)/serials.tsx` | `getMyAppointments()` (with the Rahim #17 demo appointment), `DEMO.consultationMs` simulated consult (`:89-96`), steps "Booked / Checked in" always `done` (`:99-101`) | always | ALWAYS MOCK + FLAG-CONTROLLED queue |
| `(tabs)/records.tsx` | hard-coded timeline, `DEMO.doctorId`, `CHECKIN.day`, journey | always | ALWAYS MOCK |
| `(tabs)/doctors.tsx` | `useDoctors()`, `mockSlots` for "available today" (`:30`) | always mock list (server overlay only) | ALWAYS MOCK + overlay |
| `booking.tsx` | `getHospitals/getDepartments/getDoctors/getSlots` (`:103-124`), `findDoctor` | always mock catalog; `createAppointment` falls back to a mock serial | ALWAYS MOCK (catalog) + FALLBACK ON ERROR (write) |
| `new-serial.tsx` | `useDoctors()`, `mockSerial` preview (`:66`, `:290`), `DEMO.patient` if the profile name is empty (`:115`, `:125`) | always | ALWAYS MOCK + FALLBACK ON ERROR |
| `assistant.tsx` (`:61`, `:89-113`) | `mockAssistantReply` | if `!isBackendConfigured() \|\| offline` (global flag) **or** any API error | FLAG-CONTROLLED + FALLBACK ON ERROR |
| `prescription.tsx` | `prescription`, `pharmacies`, `DEMO.doctorId` | always | ALWAYS MOCK |
| `report.tsx` | `report` | always | ALWAYS MOCK |
| `checkin.tsx` | `CHECKIN`, `checkinSymptoms` | always | ALWAYS MOCK |
| `emergency.tsx` | `sosHospitals` + i18n hospital names | always | ALWAYS MOCK |
| `login.tsx` (`:28`, `:147-155`) | `DEMO_ACCOUNTS`, `DEMO_PASSWORD` "Use demo account" | always visible | ALWAYS MOCK (helper) |
| `signup.tsx` / `forgot-password.tsx` | `DEMO_OTP` 123456 checked **client-side** | always | ALWAYS MOCK |
| `(receptionist)/index.tsx` | `useDesk` (Farhana's queue), `DEMO.hospital` header (`:49`), mock QR scan | always Farhana's list | FALLBACK ON ERROR (list) / ALWAYS MOCK (doctor choice) |
| `(receptionist)/walk-in.tsx` | `desk.addWalkIn` | always local | ALWAYS MOCK |
| `(doctor)/index.tsx` | `useDesk`, `DEMO.hospital` (`:35`) | **always Farhana's queue, whichever doctor is logged in** | ALWAYS MOCK (doctor id) |
| `(doctor)/consult.tsx` | `prescription` (`:28-29`, `:80`, `:97`); Rx only sent when `serial === 17` (`:26`, `:38`) | always | ALWAYS MOCK |
| `(pharmacist)/index.tsx` | `JourneyContext`, `findPharmacy`, `DEMO.patient` name (`:64`) | always | ALWAYS MOCK |
| `(hospital-admin)/index.tsx` | `useDesk` (Farhana only), `useDoctors` (mock list), `DEMO.fee` / `DEMO.minutesPerPatient` KPIs (`:43-44`) | always | ALWAYS MOCK + overlay |
| `(super-admin)/index.tsx` | `HOSPITALS`, `PLATFORM` (`:15-36`) | always | ALWAYS MOCK |
| `components/ProfileFields.tsx`, `ProfileView.tsx` | `CATALOG_HOSPITALS`, `DEPARTMENTS` pickers | always | ALWAYS MOCK (catalog) |
| `services/data.ts` auth functions | device users + `DEMO_ACCOUNTS` | backend unreachable **or any non-"definite" API error** | FALLBACK ON ERROR (§4) |

---

## 3. The API client (`src/services/api.ts`)

- **Base URL**: `process.env.EXPO_PUBLIC_API_URL`, trailing slashes removed (`:3`). Expo inlines it at **build time**, so the Vercel web build must have it set in the Vercel project env.
- **Timeout**: `REQUEST_TIMEOUT_MS = 4000` (`:4`) for every request, including AI triage and demo-login (`:228`). The backend waits up to 8 s for Gemini (`triage.py:22`), and Mongo `serverSelectionTimeoutMS` is 8000 (`db.py:18`).
- **Retries**: none.
- **Auth**: `getDemoToken` (`:222-245`) uses the real session token if one is set; otherwise it calls `/v1/auth/demo-login` for the role. If that call fails it returns `null`, and `request` throws "Sign in before using the health service." with no status, which callers treat as offline.
- **No mock fallback inside `api.ts` itself**: it always throws `ApiError`. The fallbacks are in the callers:

| Location | Catch behaviour |
|---|---|
| `data.ts:283-288` `register` | Any error except `phone_taken`/`email_taken` → **creates a local-only account** (including server 400s such as `password_short`, `phone_invalid`, `email_invalid`, and 5xx) |
| `data.ts:307-311` `login` | Any error except `invalid_credentials` → **local login** against device users and the demo accounts |
| `data.ts:326-330`, `344-348`, `362-366` | forgot / reset / change password → local fallback |
| `data.ts:385-389` `updateMe` | Local save first; the API call is fire-and-forget; errors only flip `offline` |
| `data.ts:481-488` `createAppointment` | **Any error (404, 422, timeout, auth) → `setOffline(true)` + `mockSerial` + local save → success** |
| `QueueContext.tsx:72-75` | Error → `remote=null` → demo timer and `DEMO_QUEUE` |
| `DeskContext.tsx:127-130`, `174-177` | Error → `offline=true` + refresh; the optimistic local state stays |
| `usePolling.ts:46`, `:64` | Doctors / alerts error → `offline=true`, keeps the mock or empty list |
| `assistant.tsx:93-96` | Error → `offline=true` → scripted `mockAssistantReply` |
| `utils/emergency.ts:16-18`, `EmergencyAlerts.tsx:37` | Error → `offline=true` only |

- **Offline flag** (`services/connection.ts`): one module-level boolean shared by the whole app. Any failed call above sets it to `true`; any later successful call sets it to `false`.
- **"Offline demo" badge** (`components/OfflineBadge.tsx:15`): shown when `offline && isBackendConfigured()`.
- **"Demo data · not connected to a live health service"** (`components/ui.tsx:278-288`, i18n `demoData`): `DemoNotice` is shown when `!isBackendConfigured() || offline`. It appears on Home, Serials, Records, Doctors, Profile, Assistant, Prescription, Report and Check-in. **It is hidden whenever the backend is reachable, even though Records, Prescription, Report and Check-in are always 100 % mock.**

---

## 4. Writes that may never reach the database

| Action | API call? | Local state updated on failure? | Success shown without 2xx? |
|---|---|---|---|
| **Booking** (`booking.tsx:217-237`, `new-serial.tsx:117-153` → `data.ts:461-517`) | `POST /v1/appointments` with **only** doctorId, chamberId, date and payment. **Patient name, phone, age, time and reason are never sent.** | Yes: mock serial saved to AsyncStorage | **Yes, for every error type**; it navigates to Serials or shows the success screen |
| Cancel appointment (`data.ts:553-563`) | **None** | Local only | Yes; the receptionist still sees the booking |
| **Check-in** (desk, `DeskContext:135-141`) | `POST /v1/queue/{id}/check-in`, **only if** the patient is in `remote` with an appointmentId | Optimistic local patch first, never rolled back | Yes (optimistic); only corrected if a later poll succeeds |
| QR scan (`DeskContext:151-156`) | Same as check-in (mock "next not-arrived") | Same | Yes |
| **No-show / restore** | `POST …/no-show` / `…/restore`, same condition | Optimistic | Yes |
| **Walk-in** (`DeskContext:158-168`) | **None** | Local React state only (lost on reload, other devices never see it) | Yes |
| **Call next** (`DeskContext:170-180`) | `POST /v1/queue/{doctorId}/call-next` only if `remote` exists | Local "now serving" jumps first | Yes; a 409 "no checked-in patients" is swallowed |
| Finish visit (`DeskContext:149`) | **None** | Local only | Yes |
| **Prescription send** (`consult.tsx:38`) | **None**; only applied when serial is #17 | In-memory `JourneyContext` | Yes |
| **Pharmacy reserve / accept / partial / reject / mark ready** | **None**; no pharmacy endpoints exist (the `pharmacies` collection is seeded but unused) | In-memory `JourneyContext` (same device and session only) | Yes |
| **SOS** (`emergency.tsx:31` → `utils/emergency.ts`) | `POST /v1/emergency/alerts`, fire-and-forget after `tel:999` | n/a | The dialer opens regardless (correct); alert failure is silent |
| SOS from check-in (`checkin.tsx:146`) | Same, but **no `patientName`/`phone` sent**, so the backend records **"Rahim Uddin"** (`emergency.py:14`) | — | — |
| SOS from the AI chat (`assistant.tsx:305`) | `call999()` with **no alert** | — | — |
| **Recovery check-in** (`checkin.tsx:35`) | **None** (except the red-flag 999 above) | In-memory | Yes |
| **Profile edit** (`data.ts:379-391`) | `PUT /v1/users/me`, best effort, **only if a server token exists** | Saved locally first | Yes, always |
| **Sign-up** (`data.ts:275-296`) | `POST /v1/auth/register` | Falls back to a **local-only account** on timeout, 5xx or **400 validation errors** | **Yes**; the user is logged in to an account the server does not have |
| Login | `POST /v1/auth/login` | Falls back to device accounts on any non-401 error | Yes; then requests use the role's demo-login token, not the user's |
| Change / reset password | API | Local fallback | Yes |

---

## 5. Backend

### 5.1 `backend/app/triage.py` scripted fallback
Order of checks: red-flag keywords → Gemini (`gemini-2.5-flash`, 8 s timeout, JSON validated) → scripted reply. The scripted reply is used when there is no `GEMINI_API_KEY`, on timeout, on an HTTP error, or on bad JSON or a bad shape (`:157-183`).

- `:116-120` red flag: no AI call; returns "These symptoms can be serious. Please call 999…" and creates an alert with **default `patientName` "Rahim Uddin"** (`:200`, `emergency.py:14`).
- `:222-224` first message: "I am sorry you are unwell. Do you have a thermometer reading? What is your temperature right now…"
- `:225-227` **second and later messages, whatever the user wrote**: "Thank you. With fever for 3 days and a rash, possible conditions to consider include dengue or a viral fever… tests such as CBC and NS1… see a Medicine specialist today." With `riskLevel: moderate` and source "DGHS National Dengue Guideline". BN text is the same (`:132`).
- When the fallback is used, the model's turn is not saved to `history` (only user turns), so Gemini later sees several user turns in a row.
- The system prompt's few-shot examples (`:80-112`) contain concrete symptoms (fever 2 days, pregnant 4 months, back pain, chest pressure). They are lower risk, but are a possible source of echoed details.

### 5.2 `seed.py` (runs at every startup via `main.py:13-17`; seeds only if `doctors` is empty)
- `doctors`: **only 2**: `doctor-farhana` and `doctor-tanvir`.
- `chambers`: **only 1**: `dhaka-medicare-hospital-dhanmondi`.
- `queue`: Farhana's #12–#17 (same as `DEMO_QUEUE`); #17 Rahim has `demoSlot: true`.
- `pharmacies`: 3 (unused by any route).
- `queue_state`: farhana `nowServing 12`, tanvir `0`.

`accounts.py:301-332` `seed_users()` adds the 6 demo users (password `demo123`) at every start if they are missing.

`reset_demo.py` drops `doctors`, `chambers`, `queue`, `pharmacies` and `queue_state`, then reseeds. It does **not** clear `users`, `sessions`, `conversations` or `emergency_alerts`.

### 5.3 Endpoints that return hard-coded data or ignore the caller
- `POST /v1/auth/demo-login` (`auth.py:21-25`): hard-coded names; the token is random and **never verified anywhere**.
- `POST /v1/appointments` (`clinic.py:59-96`):
  - **No auth.** It never reads who is booking.
  - The **first booking for a doctor claims the seeded `demoSlot` row (#17, Rahim)**: it updates payment and date and creates **no new row**.
  - Later bookings insert a row with **`patientName: "Rahim Uddin"`, `phone: "1711234567"`, `age: 34`, `summary: "New booking"`** (`:91-92`).
- `_confirmation` (`clinic.py:99-104`): `estimatedTime` is computed from a hard-coded "10:30" and serial 17.
- `/v1/queue/*` and `/v1/emergency/*`: no auth; they read Mongo correctly.
- `GET /v1/doctors`: reads Mongo, but only the seeded `doctors` collection. **`/v1/auth/register` with role doctor writes only to `users`.** Nothing creates a `doctors`, `chambers` or `queue_state` entry, so a new doctor can never be booked or have a queue (`_queue` returns 404 "Doctor not found").
- `/v1/ai/transcribe`: no mock; it returns 503 or 502 errors.

---

## 6. Screen by screen

| Screen | Role | Data source | Falls back to mock? |
|---|---|---|---|
| Login | all | `POST /v1/auth/login` | **Yes**: on timeout, network error or any non-`invalid_credentials` error → device accounts plus `DEMO_ACCOUNTS`/`demo123` |
| Sign-up | all except super admin | `POST /v1/auth/register`; OTP checked client-side against `123456` | **Yes**: any error except phone/email taken → local-only account |
| Patient Home | patient | `QueueContext` (mock initial Farhana #17) + `GET /v1/queue/{doctorId}` only if Serials polled it | **Yes, always**: the card is the demo appointment until something is booked; time is always `DEMO.visitTime` |
| Serials | patient | `getMyAppointments()` (AsyncStorage + demo #17) + `GET /v1/queue/{doctorId}` every 3 s | **Yes**: the list is always local and includes Rahim #17; the queue falls back to the 8 s timer on any error, including a 404 for unseeded doctors |
| Records | patient | none | **Always mock** |
| Doctors tab | patient | mock `doctors` + `GET /v1/doctors` overlay | **Yes**: mock is the master list; server-only doctors are ignored |
| Booking flow (`booking.tsx`, `new-serial.tsx`) | patient | catalog = mock only; write = `POST /v1/appointments` | **Yes**: any error gives a mock serial, saved locally, shown as success |
| AI assistant | patient | `POST /v1/ai/agents/symptom-triage/messages` | **Yes**: if not configured, if the global `offline` flag is set, or on any error/timeout (4 s) → scripted dengue reply |
| Receptionist queue | receptionist | `GET /v1/queue/doctor-farhana` (fixed) + check-in/no-show/restore APIs | **Yes**: on any poll error, `DEMO_QUEUE`; walk-ins are always local; always Farhana's list |
| Doctor dashboard | doctor | same queue (always Farhana) + `call-next` + alerts | **Yes**: same as receptionist; ignores the logged-in doctor |
| Consultation / e-Rx | doctor | mock `prescription` | **Always mock**; Rx only reaches the patient (same device) if serial is #17 |
| Pharmacy | pharmacist | `JourneyContext` (in-memory) + mock `pharmacies` | **Always mock**; no API |
| Hospital admin | hospitalAdmin (web) | Farhana's desk queue + `useDoctors` overlay + `GET /v1/emergency/alerts` | **Yes**: KPIs from the mock/fallback queue and `DEMO.fee`; doctor table = mock catalog |
| Super admin | superAdmin (web) | `HOSPITALS`, `PLATFORM` | **Always mock**; approve toggles are local state |
| Emergency / SOS | patient | `tel:999` + `POST /v1/emergency/alerts` (background) | Hospital list is always mock; the alert fails silently |
| Prescription / Report / Check-in | patient | mock + `JourneyContext` | **Always mock**; the `DemoNotice` disappears when the backend is reachable |

---

## Prioritised causes

### (a) A booking does not reach the receptionist
1. **`data.ts:481-488` swallows every booking error** and shows success with a mock serial.
   - Only `doctor-farhana` can succeed. Every other mock doctor sends chamberId `${hospital}-${id}`, which is not seeded, and most doctor ids are not in Mongo, so the backend returns 404 and the booking is saved on the device only.
   - Dr. Tanvir also gets a 404 because of the chamber mismatch.
2. **The first Farhana booking does not create a row.** It overwrites the seeded #17 "Rahim Uddin" (`clinic.py:80-84`), so the receptionist sees the same old Rahim row. Later rows are also labelled "Rahim Uddin" (`clinic.py:91`), because the frontend never sends the patient's details.
3. **Receptionist and doctor screens only ever show Farhana's queue** (`QueueContext.tsx:36`; nothing sets doctorId from the staff profile).
4. **Any failed or slow poll (over 4 s) replaces the server queue with `DEMO_QUEUE`** (`QueueContext.tsx:72-75` → `DeskContext.tsx:60`), so the receptionist may be looking at mock patients.
5. Cancel, walk-in and finish visit are local only.

### (b) A newly created doctor does not appear
1. `register` (`accounts.py:195-223`) writes only to `users`; no `doctors`, `chambers` or `queue_state` document is created.
2. `useDoctors` overlays server data onto the mock catalog and **drops doctors the catalog does not have** (`usePolling.ts:42-43`).
3. `booking.tsx` uses `getDoctors()` from `data.ts`, which is **mock only** and never calls the API (`data.ts:64-70`).
4. `findDoctor(unknownId)` silently returns Farhana (`mock.ts:274-276`). The doctor dashboard always shows Farhana's queue.

### (c) New patients see someone else's data
1. `getMyAppointments()` **always puts the demo appointment "Rahim Uddin · Dr. Farhana · #17, today" first** (`data.ts:546-550`).
2. **`shushastho.appointments` is device-wide, not per user** (`data.ts:131`): the previous user's bookings show for the next account on the same browser or phone.
3. `QueueContext` starts at Farhana #17 (`QueueContext.tsx:35-41`), so every Home screen shows "Your serial #17 · 10:30 AM".
4. Queue, Desk and Journey providers sit **above** `AuthProvider` (`_layout.tsx:87-97`), so in-memory state (Rx, pharmacy, check-in, queue) survives logout and role switch.
5. Records, Prescription, Report and Check-in are fixed to Rahim's dengue story (and i18n text such as "Mr. Rahim" and "Dr. Farhana Ahmed will review…").
6. The backend labels new bookings and check-in/AI alerts "Rahim Uddin" (`clinic.py:91`, `emergency.py:14`).
7. A login fallback to the device leaves no server token, so API calls use the **shared role demo-login token** rather than the user's own.

### (d) The AI "invents" symptoms
1. **Frontend scripted fallback**: from the 2nd message on, it **always** says "With fever for 3 days and a rash … dengue … CBC and NS1" (`mock.ts:337-346`, `i18n.ts:62/677`), whatever the user typed.
2. **The global `offline` flag disables the live AI**: `connected = isBackendConfigured() && !offline` (`assistant.tsx:61`). Any earlier failure anywhere (for example the Serials poll returning 404 for a non-seeded doctor, or a 4 s timeout) makes the chat use only the script, and nothing on the assistant screen clears the flag.
3. **Timeout mismatch**: the frontend aborts after 4 s (`api.ts:4`), but the backend allows Gemini 8 s plus Vercel cold start plus Mongo. Slow Gemini replies become the scripted dengue reply.
4. **The backend fallback says the same dengue text** for message 2+ when Gemini is missing, slow or invalid (`triage.py:225-227`).
5. Lower risk: the few-shot examples in the system prompt contain concrete symptoms the model could echo (`triage.py:80-112`).

---

## Step 1 fix: API reliability and no fake success (branch `fix-1-api-reliability`)

This section describes what changed. Sections 1–6 above describe the code **before** the fix.

### What changed

- **API client** (`src/services/api.ts`)
  - Timeouts: 20 s by default; 25 s for AI triage and voice transcription.
  - GET requests retry once, after 1.5 s, on a network error, a timeout or a 5xx. POST, PUT, PATCH and DELETE never retry.
  - Every failure throws an `ApiError` with a `kind`: `network`, `timeout`, `http` (with `status` and the backend's `code`), `invalid_response`, `not_configured` or `unauthorized`.
  - On app load, `warmUpBackend()` sends `GET /health`.
- **Offline flag** (`src/services/connection.ts`): only the API client changes it.
  - It turns **on** for a network failure, a timeout or a 502/503/504 (gateway errors mean the backend itself could not be reached).
  - It turns **off** on the next answer below 500. A 4xx never turns it on.
- **Banner**: "Connection problem — Retry" (Bangla: "সংযোগে সমস্যা — আবার চেষ্টা") replaces "Offline demo". Retry pings `/health`, and every polling screen fetches again. `DemoNotice` ("Demo data") now shows only in demo mode.
- **AI chat**: it calls the backend every time; the offline flag no longer disables it.
  - On failure with demo mode off, it shows the error and puts the message back in the input box. The scripted reply is used only in demo mode.
- **Booking**: there is no longer a fake serial. Only the serial the server returns is saved and shown.
  - On failure the user stays on the confirm step with every input intact, sees "Your booking was not saved and no serial was given" plus the reason, and gets a **Retry** button.
  - A retry reuses the same `Idempotency-Key`, so it cannot book twice.
- **Sign-up, login, forgot/reset password, change password, profile edit**: with a backend configured, only a 2xx counts.
  - There is no local-only account and no local login fallback.
  - A network error, timeout or 5xx shows "Could not reach the health service…" and the user stays on the form.
- **Demo-mode switch**: `EXPO_PUBLIC_DEMO_MODE` defaults to `"false"`. `isDemoMode()` is true only when it is `"true"` **or** `EXPO_PUBLIC_API_URL` is not set (no backend means pure demo, as CLAUDE.md requires).
  - With demo mode off, a failed read no longer swaps in mock data:
    - the Doctors list stays empty;
    - the live queue keeps the last server queue, and the 8 s demo timer does not run;
    - the receptionist and doctor lists show no `DEMO_QUEUE`;
    - the AI chat gives no scripted reply.
- **Backend**: `GET /health` returns `{"ok": true, ...}` after pinging MongoDB, or 503 with `{"ok": false, ...}` if the ping fails. Tests are in `backend/tests/test_health.py`.

### TODO (later steps): writes with no API yet

These still change local state only. No API calls were added in step 1.

| Action | Where | Today |
|---|---|---|
| Walk-in | `DeskContext.addWalkIn` | Local React state only |
| Finish visit | `DeskContext.finishVisit` | Local only |
| Cancel appointment | `data.ts cancelAppointment` | Device only; the receptionist still sees the booking |
| Prescription send | `consult.tsx` → `JourneyContext` | In memory |
| Pharmacy reserve / accept / partial / reject / mark ready | pharmacist screens → `JourneyContext` | In memory; no pharmacy endpoints exist |
| Recovery check-in | `checkin.tsx` | In memory (the red-flag 999 call and alert still work) |

### TODO: screens with no backend endpoint (still mock, even with demo mode off)

These keep their current mock data on purpose. Because `DemoNotice` now shows only in demo mode, **with demo mode off these screens no longer say they are demo data**. Add an explicit label or a real endpoint in a later step.

- Records / health timeline (`(tabs)/records.tsx`)
- Prescription (`prescription.tsx`) and Consultation / e-Rx (`(doctor)/consult.tsx`)
- Report and AI summary (`report.tsx`)
- Recovery check-in (`checkin.tsx`)
- Pharmacy (`(pharmacist)/*`)
- Super-admin dashboard (`(super-admin)/*`)
- Booking catalog: `getHospitals`, `getDepartments`, `getDoctors`, `getSlots` in `data.ts` (hospitals, departments, doctors and slots in the booking wizard). The Doctors tab overlays `GET /v1/doctors` on the mock catalog and drops server-only doctors (`usePolling.ts useDoctors`). The New serial slot picker also previews mock serial numbers (`new-serial.tsx` `mockSerial`) before booking. The success screen shows only the server's serial.

### Still open from the audit (out of scope for step 1)

- The queue still **starts** at Dr. Farhana #17 / now serving #12 (`QueueContext` initial state). With demo mode off the timer no longer moves it, but these placeholder numbers show until a poll succeeds.
- The demo appointment (#17) is still always added to "My appointments", and appointments are still stored per device (section 2).
- The demo role switcher and the device copy of accounts still work locally. `changePassword` without a server token (after a role switch) is still local.
- The backend still labels bookings "Rahim Uddin" and seeds only Dr. Farhana's chamber (section 5).
- Check-in, no-show and call-next still update the screen optimistically. On failure they reload the server queue instead of setting the old offline flag.

### How to verify booking failure (manual check)

There is no frontend test runner in the project (no jest), so this check is manual. The API client's retry, typed-error and offline-flag rules were also checked with a throwaway Node script against a mocked `fetch`; that script is not committed.

1. Run the app with `EXPO_PUBLIC_API_URL` set to an address that does not answer, for example `http://127.0.0.1:9`, and `EXPO_PUBLIC_DEMO_MODE` unset.
2. Log in fails with "Could not reach the health service…", which shows the login fallback is gone. To reach booking, run the backend locally, log in as the demo patient (01711000001 / demo123), then stop the backend.
3. Book any doctor up to the review step and press **Confirm booking**.
4. Expected: at once for a refused connection, or after up to 20 s if the server hangs (a booking is a POST, so it is not retried), a yellow card says "Your booking was not saved and no serial was given. Could not reach the health service…" and shows a **Retry** button. The **Connection problem — Retry** banner shows at the top. The app stays on the review step, the patient details are unchanged, no serial appears, and Serials has no new booking.
5. Start the backend again and press **Retry**. With Dr. Farhana Ahmed the booking succeeds with the server's serial. Other doctors get the server's 404 message "Doctor or chamber not found" (no chamber is seeded for them; see section 5), and still no fake serial.

---

## Step 2 fix: real catalog, real bookings, per-user data (branch `fix-2-real-data`)

### What changed
- **Catalog from MongoDB.** Hospitals, departments, doctors and their visiting times now come from `GET /v1/hospitals`, `/v1/departments`, `/v1/doctors` and `/v1/doctors/{id}/slots?date=`.
  - The frontend keeps them in `src/services/catalog.ts`. The booking wizard, quick booking, Doctors tab, profile pickers, Home and Serials all read from it.
  - A lookup of an unknown doctor returns nothing; it no longer falls back to Dr. Farhana.
  - The seed adds the 15 catalog doctors to existing databases too.
- **New doctors appear.** Signing up as a doctor (or editing the profile) creates a bookable doctor with a chamber, a default schedule (Sat–Thu, 10:00–12:30) and a queue. Doctors who signed up before this fix are added at backend startup.
- **Bookings are real.**
  - `POST /v1/appointments` needs sign-in, and sends the patient, time and reason. The backend stores the real name, phone and age.
  - Serials are per doctor per day, from an atomic counter. Dr. Farhana's waiting room is #12–#16, so the first real booking of a day gets #17.
  - No "Rahim Uddin" rows are created, and the seeded #17 placeholder is gone; startup deletes an unclaimed one.
  - A time already booked is unavailable to the next patient.
- **Per-user data.**
  - "My appointments" comes from `GET /v1/appointments/mine`; there is no always-present #17. Cancel uses `POST /v1/appointments/{id}/cancel`.
  - A patient polling a queue only gets their own row back.
  - Queue, front desk and journey state are re-created on every login, logout and role switch.
- **Staff see their own doctors.** `GET /v1/users/me/workplace` returns:
  - for a doctor: their own queue;
  - for the front desk or a hospital admin: every doctor of their hospital, with a doctor picker.

  Headers show their real hospital. Check-in, no-show and call-next need a staff account.
- **The role switcher** (`/v1/auth/demo-login`) now signs in as the seeded demo account with a real session.
- **AI**: there is no scripted fallback any more. When Gemini fails, the API answers `503 ai_unavailable` and the app shows that message in the user's language. Red-flag rules still answer at once.
- **Emergency alerts** use the signed-in user's name, or "Unknown patient". The "Rahim Uddin" default is gone.

### Still mock (later steps)
- These screens still have no endpoint: Records / timeline, Prescription, Consultation e-Rx, Report, Recovery check-in, Pharmacy, Super admin, and the SOS hospital list (`sosHospitals`).
- These writes are still local only: walk-in, finish visit, prescription send, pharmacy actions and recovery check-in.
- The OTP is still the fixed `123456`. The 6 demo accounts and the role switcher remain, but they now use real server sessions.
- The Doctors tab's "available today" uses the doctor's schedule only. Bookings are checked when a time is picked.
- New doctors get a default schedule; editing the schedule needs a later step.

### Tests
- `backend/tests/test_real_data.py` (mongomock, so no real database) covers:
  - (a) a booking reaches the receptionist with the real name;
  - (b) a new doctor appears and can be booked;
  - (c) patients only see their own data, and patients can't check anyone in;
  - (d) an AI failure is an error, not dengue text;
  - slot taken and cancel, sign-in required, red-flag alert names, and the demo-login session.
- The frontend API client was also checked end to end against the backend on in-memory MongoDB.

---

## Step 3 fix: clinical records on the server (branch `fix-3-clinical-data`)

### What changed
- **New backend module `backend/app/care.py`.** It stores everything in MongoDB, and each collection is seeded only when missing:
  - `medicines`
  - `prescriptions`
  - `pharmacy_orders`
  - `checkins`
  - `reports`
- **Consultation → prescription.**
  - The doctor's "Send & finish" calls `POST /v1/prescriptions`. Only the appointment's own doctor may send it.
  - The prescription is stored and linked to the patient's account, and the visit is finished. The booking then shows as `completed`, and the queue row as done.
  - The doctor picks medicines from `GET /v1/medicines`, never from AI text. Diagnosis is free text, and there's an optional follow-up of 3, 7 or 14 days.
  - With nothing filled in, the visit is just finished with `POST /v1/queue/{id}/finish`.
  - The diagnosis and medicines are no longer pre-filled with the dengue example.
- **Pharmacy stock and prices** come from each pharmacy's own per-medicine stock list. `GET /v1/prescriptions/{id}/pharmacies` computes, for each pharmacy:
  - how many of the prescribed medicines it has in stock;
  - the price;
  - which medicines are missing.
- **Pharmacy orders.**
  - The patient reserves with `POST /v1/pharmacy-orders`. A new request replaces one that's still waiting. Once a pharmacy has accepted, the patient can't move the order elsewhere.
  - The pharmacist sees the orders for **their own** pharmacy, matched by `profile.pharmacyId` or the organization name, via `GET /v1/pharmacy/orders`. The screen polls every 5 s.
  - The pharmacist can accept, partly accept (the price is recomputed), reject, and then mark ready. Each answer can be given only once.
- **Recovery check-in** is saved with `POST /v1/checkins`, including the day of the medicine course and a red flag. A red flag is any warning symptom or a temperature of 103 °F or more. The 999 alert still shows at once, before anything is saved.
- **Lab reports.**
  - The patient reads their own reports from `GET /v1/records/mine`. "Viewed" and "Share with doctor" are saved; sharing goes to the doctor of their latest visit.
  - A patient with no reports sees an empty state.
  - The comparison with the last report is computed from the patient's own older report with the same test.
  - The demo patient account (01711000001) gets 2 fictional seeded reports. No one else gets them.
  - The fake "Save PDF" button, which only said "Saved", has been removed.
- **Records timeline** is built from the patient's real data, with an empty state when there's nothing yet:
  - bookings
  - prescriptions
  - pharmacy orders
  - reports
  - check-ins, including today's due one while the medicine course runs
  - the follow-up date

  The fixed "AI check" step and the "safety check OK" claim are gone.
- **Walk-in** is saved with `POST /v1/queue/{doctorId}/walk-in`. It gets the next serial, is already checked in, and is linked to the patient's account if that phone number has one.
- **Doctor schedule**: a new screen, *Edit visiting hours* (`src/app/(doctor)/schedule.tsx`), calls `PUT /v1/doctors/me/schedule` to save days, times and fee. Booking uses the new times at once.
- **Super admin** figures are counted live by `GET /v1/admin/overview`: hospitals, bookable doctors, patient accounts, AI chats today, and per-hospital doctors and patients today. Approving a hospital is saved.
- **SOS** lists the catalog hospitals, nearest first when location permission was **already** granted. It never asks for permission, so no prompt can cover the 999 button.
- **Frontend**:
  - `src/services/care.ts` holds every call for the above.
  - `JourneyContext` now loads the patient's records and reloads after each change and on Retry.
  - "Consultation done" on the Serials tab now comes from the server.
- **Pure demo mode** (no `EXPO_PUBLIC_API_URL`): `care.ts` uses a small local store with the demo story, so the one-device role switcher still shows doctor → patient → pharmacist. Without a backend, the schedule editor is hidden.

### Still not real (later steps)
- **OTP** is still the fixed `123456`. This is the next step (email first, then SMS).
- **Lab reports** have no upload or lab integration yet. Only the demo patient's seeded reports exist, and their summary is stored text, not generated. A shared report isn't shown on the doctor's side yet.
- **Prescriptions** use the fixed dose and schedule from the medicine list; the doctor can't change the dose yet.
- **Hospital approval** is stored but doesn't hide unapproved hospitals from booking.
- **SOS hospital call buttons** don't dial, because there are no verified hospital numbers. The 999 button dials at once.
- **"AI chats today"** counts conversations that sent a message today. Conversations aren't linked to patients, so the timeline has no "AI check" step.

### Tests
- `backend/tests/test_care.py` adds 11 mongomock tests:
  - a prescription reaches only that patient;
  - only the appointment's doctor can prescribe;
  - pharmacy stock and price, and the order flow, including partial answers and double answers;
  - a new request replaces a waiting one;
  - check-in red flag;
  - reports belong to their patient, and sharing a report;
  - walk-in serial and account link;
  - finish visit, and call-next skips finished patients;
  - the schedule editor;
  - the super admin overview and its permissions;
  - the medicine list.
- All 22 backend tests pass.
- The app's own `care.ts` and `api.ts` were run end to end against the backend on in-memory MongoDB, through new patient → doctor e-Rx → reserve → pharmacist accept and ready → check-in → walk-in → schedule → admin. They were also run in pure demo mode.
- `backend/reset_demo.py` now also clears the new collections.

---

## Step 4: every-day schedule, check-in fix, urgent priority (branch `fix-4-urgent-priority`)

### What changed
- **Every doctor is open every day for now.** The catalog and new doctors use `EVERY_DAY`, and a one-time migration (`every-day-2026-12`) opens existing doctors too. Each doctor's own Sat–Thu / Sun–Thu schedule is still in the specs, and doctors can change theirs in *Edit visiting hours*.
- **The "Checked in" step** on the patient's live queue is ticked only after the front desk checks them in. The front desk shows "No patients in today's queue yet" when its list is empty.
- **Urgent priority** (front desk; the API also allows doctors):
  - "Mark urgent" with a reason (high fever, severe pain, breathing difficulty, very weak / elderly, abnormal report, other), or a walk-in registered as urgent.
  - **Serial numbers never change.** Only the calling order does: urgent patients first, then by serial.
  - The server computes each patient's place in line (`ahead`), `estimatedMinutes` and `delayMinutes`. The patient sees "about N min later, your serial stays #17".
  - Every patient whose wait gets longer gets an in-app notice (`GET /v1/notifications/mine`), shown on Home and Serials.
  - At most 5 urgent patients per doctor per day. A mistaken mark can be undone while the patient is still waiting.
  - The reason picker always says that life-threatening cases must call 999, not wait in a chamber queue.
- **Queue model:** "done" now means *called* (`calledAt`) or *visit finished*, no longer "serial below now serving". A one-time migration (`called-at-2026-12`) keeps already-passed rows done. A patient who checks in late is called next in serial order instead of being skipped.

### Not yet
- **Email and SMS for delays.** These come with the OTP step, which uses the same email service. Today the notice is in the app only.
- **A "Call the chamber" button for patients.** This needs verified chamber phone numbers.

### Tests
- `backend/tests/test_priority.py` covers:
  - every-day slots, including a Friday;
  - an urgent walk-in is called first, the delayed patient keeps #17 and gets a notice;
  - permissions, reasons, removing a mark, the daily limit;
  - the migration.
- All 26 backend tests pass.
