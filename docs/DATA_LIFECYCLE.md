# ShuShastho: Data lifecycle

This document covers how data moves through ShuShastho: where it comes from, how it is cleaned and split, which model it trains, what the backend stores in MongoDB, which data is synthetic and which is real, how it is protected, and how the demo database is reset. It describes the code on branch `congress-final` (December 2026). File paths are relative to the repository root.

## 1. Overview

```
Research datasets (CC BY 4.0)          Clinical guidelines (DGHS, WHO, CDC)
        │ ml/scripts/prepare_*.py              │ written by hand
        ▼                                      ▼
ml/data/processed/*                    ml/guidelines/*_rules.json ──► backend/app/redflags.py (regex rules)
        │ ml/scripts/train_department.py                                 │ checked by backend/tests/test_guidelines.py
        ▼                                                                ▼
backend/app/data/department_nb.json ──► backend/app/departments.py ──► triage reply (department, Book button)
                                                                         │
App users (patients, staff) ──► FastAPI (backend/app) ──► MongoDB "shushastho" ◄── backend/app/seed.py (fictional demo data)
                                                                         ▲
                                                     backend/reset_demo.py (back to the demo start)
```

Two kinds of data never mix:

- **Model data** (research sentences, symptom lists, guideline rules) is read at build time. It holds no information about our users.
- **Runtime data** (accounts, bookings, prescriptions, chats) lives only in MongoDB. It is never used to train anything.

## 2. Sources

| Source | What it is | Licence | Where | Used for |
|---|---|---|---|---|
| Bengali Colloquial Dataset of Primary Medical Issues (BUBT, Mridha et al., 2021, DOI 10.17632/4tt953xwk2.3) | 636 Bangla sentences in which patients describe a problem, each labelled with one of 9 specialists | CC BY 4.0 | `ml/data/raw/bubt_colloquial/` | Training and testing the department model |
| Structured Bangla Disease–Symptom Dataset (KUET, Ratul et al., 2025, DOI 10.17632/rjgjh8hgrt.5) | 85 diseases × 172 symptoms (our copy: 756 rows) | CC BY 4.0 | `ml/data/raw/kuet_disease_symptom/` | A checked list of conditions and symptom terms. **Not used by the backend** and not used for training |
| DGHS *National Guideline for Clinical Management of Dengue Syndrome* | Dengue warning signs | Government guideline | `ml/guidelines/dengue_rules.json` | Red-flag rules |
| WHO maternal handbook (2013) and CDC *Hear Her* | Pregnancy danger signs | Public | `ml/guidelines/pregnancy_rules.json` | Red-flag rules |
| DGHS IMCI job aide (WHO/UNICEF IMCI) | Danger signs in children | Public | `ml/guidelines/child_rules.json` | Red-flag rules, child detection |
| WHO mhGAP Intervention Guide 2.0 | Self-harm, depression, psychosis | CC BY-NC-SA 3.0 IGO | `ml/guidelines/mental_health_rules.json` | Mental-health mode and self-harm rules |

All raw files stay unchanged. Full credits and the authors' terms ("for research, not for treatment") are in `ml/data/SOURCES.md`.

## 3. Cleaning

**BUBT** (`ml/scripts/prepare_bubt.py` → `ml/data/processed/cases.jsonl`, `summary.md`)

- Unicode NFC, collapsed whitespace, and missing spaces added between joined words ("আমারহঠাৎ" → "আমার হঠাৎ").
- The dataset's specialist labels are mapped to the app's departments. ENT, Dentist, Eye and Surgery have no doctor in the app, so the app names the specialist but offers no booking.
- Duplicates found: 626 unique texts in 636 rows, 10 repeated groups, 2 groups with conflicting labels. The conflicting rows are removed before training.
- Our own draft fields (red-flag candidates, child flag, doubtful-label notes) are marked as ours. **A doctor has not checked them.**

**KUET** (`ml/scripts/prepare_kuet.py` → `conditions.json`, `symptom_terms.csv`, `kuet_review.csv`)

- Each row is one disease's symptom list with some symptoms left out, so the file is a checklist per disease, not patient records. It is used only as a list, never for training.
- Same-meaning terms are merged, English is added for 97 blank terms and 3 translations are corrected.
- 4 diseases that don't occur in Bangladesh are excluded, and 53 diseases are marked for a doctor's review.

**Guidelines**: the rules are written by hand from the documents. Each rule file carries `test_cases` that `backend/tests/test_guidelines.py` runs against the live rules (38 tests).

## 4. Train/test split

- The **authors' own split** is used, unchanged: train 508 / test 128 rows.
- After the label-conflict rows are removed: **505 training sentences, 127 test sentences**. No test sentence is an exact copy of a training sentence.
- Smoothing and the prior are chosen by **5-fold cross-validation on the training split only** (best macro-F1 0.74). The test split is scored **once**, at the end.
- Script: `ml/scripts/train_department.py`. It writes the model to `backend/app/data/department_nb.json` (231 KB) and the report to `ml/reports/department_model.md`.

## 5. Model and results

Multinomial Naive Bayes in plain Python (no ML library in the backend). Features: 4,455 normalised words, word pairs and character 2–4-grams. Smoothing is 0.05 with a uniform prior.

| On the 127 held-out test sentences | Accuracy | Macro-F1 |
|---|---|---|
| Model, 9 specialists | 79% | 0.79 |
| Model, app department (5 + none) | 80% | 0.81 |
| Keyword rules only (baseline) | 56% | 0.46 |
| **Full backend: rules → model → keywords** | **79%** | **0.80** |

How the backend uses it (`backend/app/departments.py`):

1. Rules decide pregnancy (gynaecology), children (paediatrics) and mental health (psychiatry) first, because the dataset has no paediatrics label.
2. The model then predicts, but only if it knows at least 40% of the message's words.
3. Otherwise the keyword rules decide.

The result fills the **Book a doctor** button. It is a hint, never a diagnosis.

Limits: the dataset is small (about 35–50 sentences per specialist besides Medicine), the training sentences are all Bangla script (Banglish works through a word list), Naive Bayes probabilities are not shown, and a doctor has not checked the labels or the model.

**Other evaluation**

- The backend has **309 pytest tests**, all passing (`backend/tests/`). They include red flags on real patient sentences, guideline cases, the department model, and the checklist items in `docs/CHECKLIST_T05_T13.md`.
- An LLM safety eval has 79 cases in Bangla, Banglish and English (`ml/eval/run_safety.py`). The last saved run (10 mental-health cases) passed 9 of 10.

The language model itself (Gemini) is used as-is. Nothing is fine-tuned on any data.

## 6. Runtime data: MongoDB collections

Database `shushastho` (connection from `MONGODB_URI` in `backend/.env`, which is never committed).

**Seeded** collections hold fictional demo data from `backend/app/seed.py`. **User** collections hold what people create in the app. `reset_demo.py` drops and reseeds the collections marked "Reset: yes" (see section 9).

| Collection | Holds | Origin | Reset |
|---|---|---|---|
| `users` | Accounts: role, profile, scrypt password hash, approval state | Seeded (6 demo accounts) + user | kept |
| `sessions` | Random login tokens → phone | User | kept |
| `otp_codes`, `otp_sends`, `otp_used_tokens` | On-screen OTP mode: **hash** of the code, send counts, used tokens; auto-deleted by TTL index (5–10 min) | User | kept (expire) |
| `otp_identity` | Failed name/birth-date checks in password reset (rate limit) | User | kept |
| `hospitals`, `departments`, `doctors` | Catalog: 3 hospitals, 7 departments, 17 doctors; doctors who sign up are added | Seeded + user | yes |
| `queue` | One row per booking or walk-in: patient (from the account), doctor, date, time, server serial, payment, status, urgent flag | Seeded waiting room (#12–#16) + user | yes |
| `queue_state` | "Now serving" per doctor and day | Seeded + user | yes |
| `counters` | Atomic serial counter per doctor per day | User | yes |
| `notifications` | Booking, serial and cancellation updates behind the bell, one row per recipient (`userId`); auto-deleted by TTL index after 30 days | User | yes |
| `medicines` | What a doctor can prescribe | Seeded | yes |
| `pharmacies` | Stock and price per medicine | Seeded | yes |
| `prescriptions` | The doctor's e-Rx, linked to the appointment and the patient; earlier versions stay in `revisions` | User | yes |
| `care_chats` | One chat per finished visit between the patient and the doctor: messages, what each has seen, and whether the patient shares the prescription | User | yes |
| `pharmacy_orders` | A reserved prescription at one pharmacy and its status | User | yes |
| `checkins` | Recovery check-ins (mood, temperature, warning signs, red flag) | User | yes |
| `reports` | Lab reports; the demo patient's 2 reports are seeded | Seeded + user | yes |
| `conversations` | AI chats: the user's messages, replies and risk; linked to the account when signed in | User | kept (`--chats` clears the demo accounts' chats) |
| `emergency_alerts` | SOS and red-flag alerts shown to staff | User | yes |
| `mass_incidents` | "Many victims" reports and each hospital's answer (beds, ambulances) | User | yes |
| `bed_hospitals`, `bed_requests` | Bed availability; 30-minute holds | Seeded + user | yes |
| `ambulances`, `ambulance_requests` | Ambulance services and bookings | Seeded + user | yes |
| `geo_cache` | Approximate area for a **hashed** IP; expires after a day | User | kept (expires) |
| `migrations` | Which one-time data migrations ran | System | kept |

In SMS mode the OTP codes live in **Redis** instead, again only as an HMAC hash with a 5-minute TTL.

Who can read what (enforced by the server, tested in `backend/tests/`):

| Who | Can read |
|---|---|
| Patients | Only their own bookings, queue position, records, notices and chats |
| Doctors | Only their own queue, and they prescribe only for their own appointments. After the visit they keep the visit and their diagnosis; the medicines, tests and follow-up open (and can be changed) only while the patient shares that prescription |
| Patient-doctor chat | Only that patient and that doctor: not the front desk, not the admins |
| Front desk and hospital admin | Only the queues of their hospital's doctors |
| Super admin | Everything |
| Self-registered staff | Nothing, until an admin approves them |

## 7. Synthetic vs real data

| Data | Real or synthetic |
|---|---|
| Training and test sentences (BUBT), disease–symptom lists (KUET) | **Real research data**, published and anonymous. They contain no information about our users |
| Guideline rules | **Real guidelines**, summarised by hand |
| Demo people: Ezaz (patient), Dr. Karim (doctor), Mokhles (receptionist), Habibur Rahman (hospital admin), Nusrat Jahan (super admin), and the waiting room #12–#16 | **Synthetic.** Fictional names, phone numbers 01711000001–06 / 01711000012–16, password `demo123` |
| Hospitals, doctors, BMDC numbers, fees, pharmacy stock and prices, bed and ambulance availability | **Synthetic** demo data |
| Medicine names (for example paracetamol, ORS) | Real generic names. Doses and schedules are illustrative and are chosen by the doctor, never by the AI |
| Demo lab reports | **Synthetic** |
| Demo payments | **Synthetic.** Only `DEMO-` transaction IDs are accepted. No real money, PIN, OTP or card number is collected |
| Everything created during a demo (bookings, prescriptions, chats) | Real rows in MongoDB, made by the people using the app |

In the app, **demo mode** (`EXPO_PUBLIC_DEMO_MODE=true`, or no `EXPO_PUBLIC_API_URL`) is the only place the client-side mock data in `src/services/mock.ts` is used. With a backend configured, every screen reads from the API. A failed request shows an error with Retry, never mock data or a fake success.

## 8. Privacy and security

- **Passwords**: scrypt with a random salt per password. Plain passwords are never stored or logged.
- **Sessions**: random tokens in `sessions`. Resetting a forgotten password logs out every device. The app keeps the token on the device and never falls back to another account's token outside demo mode.
- **OTP**: only a hash of the code is stored, with expiry. Limits: 60 s between sends, 5 codes per hour, 5 tries.
- **Staff approval**: self-registered staff stay `pending` and get 403 on every staff route until an admin approves them. The server decides this; the app cannot set it.
- **Least access**: see the table in section 6. Patients never see another patient's row, even in a shared queue.
- **AI**:
  - Red-flag rules run before the AI.
  - Only the last 12 turns of a chat, each cut to 2,000 characters, are sent to Gemini.
  - Replies never cite sources and never name medicines or doses.
  - Logs record the error type, never the message text.
  - A greeting or a pregnancy-only message is not rated.
- **Location**: approximate only (from the IP address). The IP is stored only as a SHA-256 hash, for one day.
- **Secrets**: `backend/.env` and the app's `.env` are never committed.
- **Not done yet**:
  - Sessions have no expiry date.
  - Chats are kept until the user deletes them; there is no automatic retention limit.
  - Data is not encrypted at field level beyond what MongoDB Atlas provides at rest.
  - Neither the rules nor the model has been checked by a doctor.

## 9. Resetting the demo: `backend/reset_demo.py`

```
cd backend
python -X utf8 reset_demo.py            # before a rehearsal or the stage demo
python -X utf8 reset_demo.py --chats    # also clear the demo accounts' saved AI chats
```

- **Drops and reseeds**:
  - catalog: `hospitals`, `departments`, `doctors`
  - queues: `queue`, `queue_state`, `counters`, `notifications`
  - clinical records: `medicines`, `pharmacies`, `prescriptions`, `pharmacy_orders`, `checkins`, `reports`,
    `care_chats`
  - emergency: `bed_hospitals`, `bed_requests`, `ambulances`, `ambulance_requests`, `emergency_alerts`,
    `mass_incidents`
- **Result**: Dr. Karim is serving **#12**, the waiting room is #12–#16 and the next booking gets **#17**. The demo patient's two lab reports are back, and there are no leftover prescriptions, alerts, holds or notices.
- **Keeps**: user accounts and sessions (people stay logged in) and other users' chats. Doctors who signed up get their bookable doctor back.
- **Database**: the script works on the database in `backend/.env`. It drops collections, so run it only against the demo database.
- **Tests**: `backend/tests/test_reset_demo.py` runs a full rehearsal (booking, call next, prescription, pharmacy order, alert), resets, and checks the starting state.
