# Backend and AI integration

The mobile app keeps clinical data and AI credentials on the server. Configure
`EXPO_PUBLIC_API_URL` to point to a trusted HTTPS API; never put model-provider
keys or privileged credentials in an Expo public environment variable.

The initial PostgreSQL data model is documented in
[`docs/postgres-schema.sql`](./postgres-schema.sql). It covers users and
role-scoped hospital access, doctor chambers, transactional appointments and
queues, symptom-triage consent and sources, consultations and prescriptions,
pharmacy reservations, lab reports, recovery check-ins, journey events, and
audit logging. Production endpoints should enforce row ownership and hospital
membership in the API layer (and may add PostgreSQL row-level security once
the authentication claims-to-database role mapping is finalized).

The API client in `src/services/api.ts` is the integration boundary. Register an
authenticated session-token provider with `setAccessTokenProvider` when the
identity service is chosen.
Until a URL is configured, appointment and AI requests fail visibly; sample
screens are preview data, not live patient or provider records.

## Symptom-triage agent

`POST /v1/ai/agents/symptom-triage/messages`

Request JSON:

```json
{
  "conversationId": "triage-session-id",
  "message": "I have had a fever since yesterday",
  "language": "en",
  "consent": { "granted": true, "policyVersion": "ai-guidance-v1" }
}
```

Return JSON:

```json
{
  "conversationId": "triage-session-id",
  "reply": "A clinician can help assess your symptoms...",
  "riskLevel": "moderate",
  "requiresUrgentCare": false,
  "suggestedSpecialty": "General medicine",
  "sources": [{ "title": "Reviewed source" }]
}
```

The backend agent owns model access, structured intake, safety policy, source
attribution, escalation, audit trails, and any tool execution. Validate its
output server-side; the client treats replies as guidance and displays an
urgent-care notice for high/emergency risk. Do not send sensitive records until
server-side authentication, consent recording, tenant authorization, and
retention are implemented. Persist the submitted consent version and server
receipt time with the session.

## Booking

`POST /v1/appointments` accepts a provider-issued doctor and chamber ID, date,
and `cash_at_chamber` payment method. The client supplies an
`Idempotency-Key`. The server must validate availability, enforce authorization,
lock the serial transactionally, and return:

```json
{
  "appointmentId": "appointment-id",
  "serialNumber": "05",
  "estimatedTime": "10:30 AM"
}
```

Use the shared `{ "error": { "code": "...", "message": "..." } }` error
envelope for non-2xx responses. Protect all health, booking, and role-scoped
resources with server-side authorization and audit logging.

## Accounts (log in, sign up, profile)

The app signs in with **phone number or email + password**. Users are stored in the MongoDB `users` collection
(`_id` = canonical phone, e.g. `01711000001`) with their `role` and a **scrypt-hashed password** — never plain text.
Login returns an opaque session token (collection `sessions`); send it as `Authorization: Bearer <token>`.
Code: `backend/app/accounts.py`.

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| POST | `/v1/auth/otp/send` | `{ purpose, identifier, name?, dob?, age? }` (purpose: `signup` or `reset`; signup: the new phone; reset: the account's phone or email; name + dob/age needed for reset while SMS is paused) | `{ sent, to (masked), expiresIn, resendIn, delivery, code? }`; `400` `identity_mismatch`, `429` `identity_locked` (reset, on-screen mode); `409` `phone_taken`; `404` `not_found`; `429` `otp_cooldown` (`retryAfter`) / `otp_limit`; `502` `sms_failed`; `503` `otp_unavailable` |
| POST | `/v1/auth/otp/verify` | `{ purpose, identifier, code }` | `{ verificationToken, expiresIn }`; `400` `otp_wrong` (`attemptsLeft`) / `otp_expired` / `otp_too_many` |
| POST | `/v1/auth/register` | `{ password, profile, verificationToken }` (`profile.role` = patient / doctor / receptionist / pharmacist / hospitalAdmin) | `201 { token, profile }`; `409` `phone_taken` / `email_taken`; `400` `otp_token_invalid` |
| POST | `/v1/auth/login` | `{ identifier, password }` | `{ token, profile }`; `401` `invalid_credentials` |
| POST | `/v1/auth/reset-password` | `{ verificationToken, newPassword }` | `{ ok: true }` (logs out every session); `400` `otp_token_invalid` / `password_short` |
| GET | `/v1/users/me` | – | the profile |
| PUT | `/v1/users/me` | partial profile (role and phone cannot change) | the updated profile |
| POST | `/v1/users/me/change-password` | `{ currentPassword, newPassword }` | `{ ok: true }`; `400` `wrong_password` |
| GET | `/v1/admin/staff/pending` | – (super admin: everyone; hospital admin: own hospital's doctors + front desk) | list of pending staff |
| GET | `/v1/geo/ip` | – (no sign-in) | `{ city, district, region, country, countryCode, lat, lng, approximate: true }` from the caller's IP via ip-api.com (cached a day per IP hash; pauses when ip-api's 45/min limit runs out); `503` `geo_unavailable`, `404` `geo_not_found` |
| POST | `/v1/admin/staff/{phone}/decision` | `{ approve: true \| false }` | the updated entry; `404` not in scope; `409` `already_decided` |

**Staff approval.** A self-registered doctor / front desk / pharmacist / hospital admin gets `profile.approval =
"pending"`. They can log in and use the three `/v1/users/me` routes above, but every other signed-in route answers
`403 account_pending` until an admin approves (a pending doctor is not bookable either). Patients, seeded accounts
and staff created by the super admin (`POST /v1/admin/staff`) are approved. Moving to another hospital or pharmacy
(`hospitalId` / `organization` in `PUT /v1/users/me`) sets the account back to pending.

Errors use `{ "error": { "message", "code" } }`. Passwords need at least 6 characters. Log in is phone/email +
password only (no code).

**One-time codes (sign-up, forgot password).** `OTP_MODE` chooses the delivery:

- **`screen` (default, TEMPORARY while SMS is paused)** — `backend/app/otp_screen.py`. Codes are stored hashed in
  MongoDB (`otp_codes`, same 5 min / 5 tries / 60 s / 5 per hour rules) and `otp/send` returns `delivery: "screen"`
  with the `code`, which the app shows. The verification token is a JWT (HS256, 10 min, `sub` = phone, `purpose`,
  `jti`); spending it writes its `jti` to `otp_used_tokens`, so it works once. Because anyone can read an on-screen
  code, a reset first needs the account's full name plus its date of birth or age (5 wrong tries per hour, then
  `identity_locked`). Set `JWT_SECRET` (long random string); without it the key is derived from `MONGODB_URI`.
- **`sms` (paused)** — `backend/app/otp.py`, `backend/app/sms.py`. `otp/send` texts a random
6-digit code by SMS only (BulkSMSBD). Redis keeps only an HMAC of it for 5 minutes; 5 wrong tries delete it; a new
code can be sent after 60 s, at most 5 per phone per hour. `otp/verify` returns a verification token (10 minutes,
bound to the phone and purpose) that `register` / `reset-password` spend once. Environment:

| Variable | |
| --- | --- |
| `REDIS_URL` | Upstash: `rediss://default:<password>@<host>:6379` (without it `otp/send` answers `503 otp_unavailable`) |
| `OTP_SECRET` | long random string mixed into the code hashes |
| `BULKSMSBD_API_KEY`, `BULKSMSBD_SENDER_ID` | from the BulkSMSBD dashboard (without them `otp/send` answers `502 sms_failed`) |
| `BULKSMSBD_URL` | optional, default `http://bulksmsbd.net/api/smsapi` (success = `response_code` 202) |

Pure demo mode (app without `EXPO_PUBLIC_API_URL`) has no SMS: the code there is `123456`.

**Demo accounts** (seeded on server start if missing, password `demo123`): patient `01711000001`, doctor `01711000002`,
receptionist `01711000003`, pharmacist `01711000004`, hospital admin `01711000005`, super admin `01711000006`.

**Frontend:** `src/services/data.ts` calls these endpoints first when `EXPO_PUBLIC_API_URL` is set. A definite answer
(wrong password, phone already used) is final; if the server cannot be reached the same call falls back to the accounts
saved on the device, so the demo keeps working offline. The session token is kept in AsyncStorage (stay logged in until
Log out).
