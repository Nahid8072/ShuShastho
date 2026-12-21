# AI agent — Step 0 inventory

Read-only map of every backend endpoint and app action per role, used to build the agent's tool registry
(`backend/app/agent_tools.py`). Baseline before the agent work: 323 backend tests passing.

Auth model: protected routes resolve `Authorization: Bearer <token>` with `accounts.current_user()` (403
`account_pending` for staff not yet approved). Staff are limited to their own doctors by
`clinic._require_doctor_access()`: doctor -> themself, receptionist / hospital admin -> their hospital's doctors,
super admin -> all.

Legend: ✅ role + ownership enforced · ⚠️ partial · ❌ not enforced (fixed in step 1a, see bottom)

## Patient
| Task | Endpoint | R/W | Screen | Backend check |
|---|---|---|---|---|
| Symptom triage | `POST /v1/ai/agents/symptom-triage/messages` | W | assistant | optional sign-in; own chat only ✅ |
| Doctors / hospitals / departments | `GET /v1/doctors`, `/hospitals`, `/departments`, `/doctors/{id}` | R | doctors tab | public |
| Slots | `GET /v1/doctors/{id}/slots?date=` | R | booking, new-serial | public |
| Book serial | `POST /v1/appointments` (Idempotency-Key header) | W | booking, new-serial | ✅ |
| My serials | `GET /v1/appointments/mine` | R | serials | ✅ own |
| Cancel serial | `POST /v1/appointments/{id}/cancel` | W | serials | ✅ own; ❌ staff could cancel any hospital's appointment |
| Queue status | `GET /v1/queue/{doctorId}` | R | serials, home | ✅ patient sees own rows only |
| Notifications | `GET /v1/notifications/mine`, `POST /v1/notifications/{id}/read` | R/W | serials | ✅ own |
| Records | `GET /v1/records/mine` | R | records tab | ✅ own |
| Pharmacies for an Rx | `GET /v1/prescriptions/{id}/pharmacies` | R | prescription | ✅ own Rx |
| Reserve medicine | `POST /v1/pharmacy-orders` | W | prescription | ✅ own Rx |
| Recovery check-in | `POST /v1/checkins` | W | checkin | ✅ own |
| Report viewed / share | `POST /v1/reports/{id}/viewed`, `/share` | W | report | ✅ own |
| Beds | `GET /v1/beds` | R | beds | public |
| Hold bed | `POST /v1/beds/requests` | W | beds | ⚠️ anonymous allowed (emergency, by design) |
| Cancel bed hold | `POST /v1/beds/requests/{id}/cancel` | W | beds | ❌ no auth / owner |
| Ambulances | `GET /v1/ambulances` | R | ambulance | public |
| Request ambulance | `POST /v1/ambulances/requests` | W | ambulance | ⚠️ anonymous allowed (by design) |
| Cancel ambulance | `POST /v1/ambulances/requests/{id}/cancel` | W | ambulance | ❌ no auth / owner |
| SOS | `POST /v1/emergency/alerts` | W | emergency, triage | open by design |
| Profile | `GET/PUT /v1/users/me` | R/W | my-profile, edit-profile | ✅ own |
| Change password | `POST /v1/users/me/change-password` | W | change-password | ✅ (not an agent tool: secret) |

## Receptionist
| Task | Endpoint | R/W | Screen | Check |
|---|---|---|---|---|
| Workplace | `GET /v1/users/me/workplace` | R | staff homes | ✅ |
| Queue | `GET /v1/queue/{doctorId}` | R | receptionist home | ✅ workplace |
| Check-in | `POST /v1/queue/{apptId}/check-in` | W | (no screen) | ✅ |
| No-show / restore | `POST /v1/queue/{apptId}/no-show`, `/restore` | W | receptionist home | ✅ |
| Urgent / clear | `POST /v1/queue/{apptId}/priority`, `/priority/remove` | W | receptionist home | ✅ |
| Walk-in | `POST /v1/queue/{doctorId}/walk-in` | W | walk-in | ✅ |
| Call next | `POST /v1/queue/{doctorId}/call-next` | W | doctor home (API allows desk) | ✅ |
| Alerts | `GET /v1/emergency/alerts`, `PATCH /v1/emergency/alerts/{id}` | R/W | receptionist + admin homes | ❌ no auth |

## Doctor
| Task | Endpoint | R/W | Screen | Check |
|---|---|---|---|---|
| Queue / call next | `GET /v1/queue/{id}`, `POST /v1/queue/{id}/call-next` | R/W | doctor home | ✅ |
| Patient summary | queue row only (no history endpoint) | R | doctor home, consult | ✅ |
| Medicines | `GET /v1/medicines` | R | consult | public |
| Send prescription | `POST /v1/prescriptions` (also finishes the visit) | W | consult | ✅ own appointment |
| Finish visit | `POST /v1/queue/{apptId}/finish` | W | consult | ✅ |
| Schedule | `PUT /v1/doctors/me/schedule` | W | schedule | ✅ |

## Pharmacist
| Task | Endpoint | R/W | Screen | Check |
|---|---|---|---|---|
| Orders | `GET /v1/pharmacy/orders` | R | pharmacist home | ✅ own pharmacy |
| Accept / partial / reject | `POST /v1/pharmacy-orders/{id}/respond` | W | pharmacist home | ✅ |
| Ready | `POST /v1/pharmacy-orders/{id}/ready` | W | pharmacist home | ✅ |
| Low stock | — (stock holds prices, not quantities) | — | — | dropped |

## Hospital admin
| Task | Endpoint | R/W | Screen | Check |
|---|---|---|---|---|
| Pending staff | `GET /v1/admin/staff/pending` | R | admin home | ✅ own hospital |
| Approve / reject | `POST /v1/admin/staff/{phone}/decision` | W | admin home | ✅ |
| Alerts | as receptionist | R/W | admin home | ❌ |
| Update beds | `GET/PUT /v1/beds/mine` (new in step 1a; own hospital only) | W | — | new |
| Daily report | `GET /v1/admin/daily-report` (new in step 1a; desk, hospital admin, super admin) | R | — | new |

## Super admin
| Task | Endpoint | R/W | Screen | Check |
|---|---|---|---|---|
| Overview | `GET /v1/admin/overview` | R | super-admin home | ✅ |
| Approve hospital | `POST /v1/admin/hospitals/{id}/approve` | W | super-admin home | ✅ |
| Staff approvals | `/v1/admin/staff/pending`, `/decision` | R/W | super-admin home | ✅ |
| Create staff | `POST /v1/admin/staff` | W | — | ✅ |
| docs_toggle | — (nothing in the app) | — | — | dropped |

Not agent tasks: OTP, register, login, reset-password, demo-login, change-password.
`POST /v1/ai/transcribe` had no auth (❌).

## Step 1a fixes
- Bed / ambulance cancel: only the person who made the request (or, for anonymous requests, the holder of the id
  from a signed-out device) can cancel; a signed-in user cannot cancel someone else's request.
- Emergency alerts list / update: front desk, hospital admin and super admin only.
- Staff cancelling an appointment: only for their own workplace's doctors.
- New `GET /v1/beds/requests/mine` and `GET /v1/ambulances/requests/mine` (the signed-in user's active ones).
- Transcribe: rate limited per caller (12/min, MongoDB counter in `app/ratelimit.py`). It stays usable signed
  out because the assistant's voice input works before login.
