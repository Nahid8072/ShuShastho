# Update check — 2026-12-15

Read-only report. No code was changed. Baseline is the last commit before 2026-12-05: `0192a3e` (Vercel 500 fix).

## 1. Branches and commits

- `git fetch --all` returned no new data. Local `main` is the same as `origin/main` (`cec0c63`).
- The working tree has one uncommitted change: `Frontend/README.md` (+5 lines).
- Local branches: ai-accuracy, ai-red-flags, final-demo, finalupdate, fix-1 … fix-9, initial-project-upload, **main**, ml-department-model.
- Remote branches: origin/main, finalupdate, fix-3 … fix-9, initial-project-upload, ml-department-model.

### Commits on main since 2026-12-05 (all by Nahid Hasan, through PRs #12–#15)

| Date | Commit | Message |
|---|---|---|
| 2026-12-12 | cec0c63 | Merge PR #15 |
| 2026-12-12 | 9bcf460 | Add ambulance booking feature with frontend and backend integration |
| 2026-12-10 | 687f584 | Merge PR #14 |
| 2026-12-10 | e71c21f | Merge branch 'SamiunAlim:main' into main |
| 2026-12-10 | fcab2fe | feat: emergency bed management system |
| 2026-12-10 | e323fe5 | Merge PR #13 |
| 2026-12-10 | 1f594f5 | feat: emergency bed finder and AI chat launcher; update hospital data structure |
| 2026-12-10 | 48d4e8f | Merge PR #12 |
| 2026-12-09 | 6a1dac5 | feat: geo location service and OTP functionality |
| 2026-12-08 | e783277 | fix: age input visibility based on account creation status |
| 2026-12-08 | a38bfa3 | feat: staff approval process for self-registered accounts |

`git log --oneline -25 main` also shows these older commits: 0192a3e, 5889503, c96be1e, ac84c05, 4a9d72c, ed60e12, dfe342b, 86bb5d6, 0a25369, 873a281, c91e90e, 263c74f, 4ed06e1, 6e6360a.

## 2. Files changed since 2026-12-05

`git diff --stat 0192a3e main`: **51 files, +5866 / −751**.

### Frontend screens

| File | +/- | What changed |
|---|---|---|
| src/app/(tabs)/index.tsx | 154 | Home: city from approximate location, buttons for Book serial, Emergency beds and Ambulance |
| src/app/(tabs)/doctors.tsx | 31 | Nearby filter uses the new approximate location (IP lookup) or the area picker |
| src/app/ambulance.tsx | +313 new | Ambulance list sorted by availability and distance, booking, error messages |
| src/app/beds.tsx | +287 new | Emergency bed finder by bed type (general/cabin/ICU/CCU/NICU), 30-minute hold |
| src/app/(pending)/index.tsx | +131 new | "Awaiting approval / rejected" screen for self-registered staff |
| src/app/(doctor)/index.tsx | 31 | New ScreenHeader with workplace, quick-action row (Call next / consult, waiting list, schedule, profile) |
| src/app/(receptionist)/index.tsx | 65 | Quick-action filters (walk-in, waiting, urgent, no-show) |
| src/app/(pharmacist)/index.tsx | 48 | Quick-action filters (new, preparing, ready) |
| src/app/(hospital-admin)/index.tsx | 24 | Staff approvals and doctors quick actions |
| src/app/(super-admin)/index.tsx | 26 | Staff approvals and pending hospitals quick actions |
| src/app/signup.tsx | 115 | Real OTP flow (send, resend, error texts), phone-taken check, staff fields |
| src/app/forgot-password.tsx | 138 | OTP reset plus identity check (name + date of birth/age) |
| src/app/_layout.tsx | 28 | New routes; pending staff get a guarded `(pending)` group |

### Frontend components, context and services

| File | What changed |
|---|---|
| src/components/AssistantLauncher.tsx (new) | Floating AI-chat launcher with animation that opens /assistant |
| src/components/RoleDashboard.tsx (new) | Greeting by time of day, role badge, BMDC/staff-ID facts |
| src/components/StaffApprovals.tsx (new) | `usePendingStaff` hook and list to approve or reject staff |
| src/components/OtpInput.tsx | `otpErrorText()` maps backend OTP errors (wrong, expired, too many, cooldown) |
| src/components/ProfileFields.tsx | Age field visibility, hospital chips, staff ID |
| src/components/ui.tsx | `AppScreen` takes `scrollRef` |
| src/context/AuthContext.tsx | `SIGNUP_ROLES`, `awaitingApproval()` |
| src/hooks/useApproxLocation.ts (new) | IP-based approximate location and `byDistance()` |
| src/services/api.ts | Types and calls for beds, ambulances, IP location, OTP and staff approval |
| src/services/beds.ts (new) | Beds store: mock data in demo mode, API otherwise |
| src/services/ambulances.ts (new) | Ambulance store: mock data in demo mode, API otherwise |
| src/services/data.ts | `sendCode()` OTP, masked phone, approval state |
| src/services/mock.ts | Bed types and hospital bed counts |
| src/constants/i18n.ts (+262) | Keys for all of the above |

### Backend

| File | What changed |
|---|---|
| main.py | New routers: staff, geo, beds, ambulances |
| ambulances.py, beds.py, geo.py, staff.py (new) | APIs for the new features |
| otp.py, otp_screen.py, sms.py (new) | OTP send/verify with signed tokens and SMS sender. Wired through accounts.py:25; there is no router of their own |
| accounts.py (+207) | OTP signup and reset, staff approval state |
| tests/ | New tests: ambulances, geo, otp, otp_screen, plus conftest |

## 3. Splash screen

- **File:** [src/app/splash.tsx](../src/app/splash.tsx). It is registered at `src/app/_layout.tsx:37`, and every protected group redirects there (`_layout.tsx:47-75`).
- **What it shows now:**
  - Logo and wordmark **সুস্বাস্থ্য**, with a small "ShuShastho" under it in Bangla mode (splash.tsx:28-29)
  - Tagline `L('tagline')`: **"আপনার স্বাস্থ্যের বিশ্বস্ত সঙ্গী"** / "Your trusted health companion" (i18n.ts:1211 / 444)
  - `chooseLanguage` label and two cards: **বাংলা** (Bangla) and **English** (ইংরেজি), with an "optionSelected" chip (splash.tsx:12-15, 54)
  - `changeLaterInSettings` note (splash.tsx:61)
  - Buttons: `logIn` → /login and `createAccount` → /signup (splash.tsx:65-66)
  - A large faint alpana in the background (opacity 0.1, splash.tsx:22)
- **No changes since 2026-12-05.**

## 4. AI files and demo mode

| Item | Found? | Wired in? |
|---|---|---|
| backend/app/dept_model.py | **No file by this name.** The real file is `backend/app/department_model.py` | Yes. departments.py:12/24 imports it; `detect()` calls `department_model.predict()` (departments.py:103); triage.py:28 imports `detect`. Model data is `app/data/department_nb.json` (department_model.py:21) |
| backend/app/banglish.py | Yes | Yes: redflags.py:25, departments.py:13, department_model.py:13 (`normalize`) |
| backend/app/knowledge.py | **No** (not on any branch) | — |
| dengue_rules.json | Yes, in `ml/guidelines/` | **Not loaded at runtime.** Only cited in a comment (redflags.py:90); the rules are hand-written regex in redflags.py |
| child_rules.json | Yes, in `ml/guidelines/` | **Not loaded.** Child logic is regex in departments.py:76 (`is_child`) |
| pregnancy_rules.json | Yes, in `ml/guidelines/` | **Not loaded.** Pregnancy red flags are regex in redflags.py:56-61, 98 |
| EXPO_PUBLIC_DEMO_MODE | Yes | `DEMO_MODE_FLAG` (connection.ts:48); `isDemoMode()` = flag OR no API URL (api.ts:289). Used in assistant.tsx:185, QueueContext, DeskContext, catalog.ts, beds.ts, ambulances.ts, data.ts:100. `.env` sets only `EXPO_PUBLIC_API_URL`, so demo mode is off when that backend is set |

Only one commit on any branch touched these rule files: `ed60e12` (the AI agent commit).

## 5. Remaining mock.ts imports

There are **30 files** that import `services/mock`. Most import only types or small helpers. The table splits imports into those that bring in demo **data** and those that only bring in types or helpers.

| File | Imports | Kind |
|---|---|---|
| src/app/(doctor)/consult.tsx | `DEMO`, `prescription` | **data** |
| src/app/(hospital-admin)/index.tsx | `DEMO` | **data** |
| src/app/(tabs)/serials.tsx | `DEMO`, timeLabel, Localized | **data** |
| src/app/(tabs)/doctors.tsx | `mockSlots`, DemoDoctor | **data** |
| src/app/assistant.tsx | `mockAssistantReply`, delay, matchDepartment | **data** (demo-mode replies only) |
| src/app/checkin.tsx | `CHECKIN`, `checkinSymptoms` | **data** |
| src/app/new-serial.tsx | `mockSerial`, timeLabel, types | **data** |
| src/app/beds.tsx | `BED_TYPES`, timeLabel | constant + helper |
| src/app/booking.tsx | matchDepartment, types | helper |
| src/app/(doctor)/schedule.tsx, (tabs)/index.tsx, (tabs)/records.tsx, ambulance.tsx | timeLabel (+types) | helper |
| src/app/prescription.tsx, report.tsx | types only | type |
| src/components/StaffDoctorPicker.tsx | `DEMO` | **data** |
| src/components/AiSummary, StepIndicator, form, ui | Localized | type |
| src/context/AuthContext.tsx | `DEMO_STAFF` | **data** |
| src/context/DeskContext.tsx | `DEMO`, `DEMO_QUEUE` | **data** (demo-mode only) |
| src/context/QueueContext.tsx | `DEMO` | **data** (demo-mode only) |
| src/context/LanguageContext.tsx, hooks/usePolling.ts, utils/geo.ts | types | type |
| src/services/care.ts | DEMO, demoReports, HOSPITALS, MEDICINES, pharmacies, PLATFORM, prescription, TESTS | **data** |
| src/services/catalog.ts | CATALOG_HOSPITALS, DEPARTMENTS, doctors, timeLabel | **data** (demo mode) |
| src/services/data.ts | DEMO, DEMO_OTP, DEMO_STAFF, findDoctor, mockSerial, mockSlots, delay | **data** |
| src/services/beds.ts | CATALOG_HOSPITALS | **data** (demo mode) |

**Totals:** 15 files import data values (8 screens/components, 3 contexts, 4 services). 15 files import only types, constants or helpers.

## 6. Status table

| Item | Status | Evidence |
|---|---|---|
| main is in sync with origin | DONE | `main...origin/main`, HEAD cec0c63 |
| Staff approval flow | DONE | src/app/(pending)/index.tsx, src/components/StaffApprovals.tsx, backend/app/staff.py, main.py |
| Real OTP (signup / reset) | DONE | backend/app/otp.py, accounts.py:25, src/components/OtpInput.tsx, signup.tsx, forgot-password.tsx |
| Geo / approximate location | DONE | backend/app/geo.py, src/hooks/useApproxLocation.ts, (tabs)/doctors.tsx |
| Emergency bed finder | DONE | src/app/beds.tsx, src/services/beds.ts, backend/app/beds.py |
| Ambulance booking | DONE | src/app/ambulance.tsx, src/services/ambulances.ts, backend/app/ambulances.py |
| AI chat launcher | DONE | src/components/AssistantLauncher.tsx |
| Splash with language choice | DONE (unchanged since 12-05) | src/app/splash.tsx:12-66, i18n.ts:444/1211 |
| Department ML model (`dept_model.py`) | DONE under another name | backend/app/department_model.py:21,72; departments.py:12,103 |
| banglish.py normalisation | DONE | backend/app/banglish.py; redflags.py:25; departments.py:13 |
| knowledge.py | NOT STARTED | file missing on all branches |
| dengue_rules.json in use | PARTIAL | ml/guidelines/dengue_rules.json exists; only cited at redflags.py:90, never loaded |
| child_rules.json in use | PARTIAL | ml/guidelines/child_rules.json exists; logic is regex in departments.py:76 |
| pregnancy_rules.json in use | PARTIAL | ml/guidelines/pregnancy_rules.json exists; logic is regex in redflags.py:56-61,98 |
| EXPO_PUBLIC_DEMO_MODE handling | DONE | connection.ts:48; api.ts:289; assistant.tsx:185; QueueContext.tsx:61; beds.ts:164; ambulances.ts:77 |
| Mock data removed from screens | PARTIAL | 15 files still import mock data values (section 5) |
| Uncommitted local change | NOTE | Frontend/README.md (+5) |
