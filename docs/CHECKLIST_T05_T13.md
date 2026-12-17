# Checklist T05, T07, T10–T13: verification note

Branch `congress-final`, 2026-12-16. Automated checks: `backend/tests/test_checklist.py` (24 tests) and `backend/tests/test_core_flow.py` (6 tests). Full backend suite: **306 passed**.

The tests run the FastAPI app against an in-memory MongoDB (mongomock). Gemini is replaced by a stub, so they check what the server does around the AI: red-flag rules, the department, the risk shown and the text it adds. They cannot check the wording Gemini writes. That part is in the manual check below.

| Item | What must be true | Automated result | Manual check in the app (backend on, demo mode off) |
|---|---|---|---|
| T05 | Staff sign-up stays pending **on the server** | PASS. A doctor, a receptionist and a pharmacist who sign up are `pending` even if the app sends `approval: "approved"`. After a new login they are still pending. They get 403 on workplace, queue, call-next, prescriptions and the pharmacy inbox. The doctor is not bookable until approved (approval itself: `test_real_data.py::test_staff_sign_up_waits_for_approval`) | Sign up as a doctor. Only the "Waiting for approval" screen shows. Approve as hospital admin. Pull to refresh and the doctor home opens |
| T07 | A new patient sees an empty Home, Serials and Records | PASS. The new account gets no appointments, notifications, prescriptions, orders, check-ins, reports, saved chats or queue rows, while the demo patient does have data | Sign up a new patient. Home shows no serial card and no medicine reminder. Serials shows "No appointments". Records shows "No records yet" |
| T10 | "hello" gets no risk level and no invented symptoms | PASS. The reply carries `assessed: false`, with no specialty, department or 999. The text is the AI's text only. The model sees only what the user wrote. A red flag or an urgent AI rating is never hidden | Type "hello" / "হ্যালো". There is no risk badge and no Book button, and the reply asks what is wrong |
| T11 | "I'm pregnant" gets no risk level and no invented symptoms | PASS. Same as T10 for "I'm pregnant", "I am 5 months pregnant", "আমি গর্ভবতী", "ami 3 maser pregnant". The department stays gynaecology. "pregnant and headache" is rated as usual, and "pregnant and bleeding" is an emergency. The prompt keeps "do not assume any symptom" | Type "I'm pregnant". There is no risk badge, the reply asks what the problem is and names no symptom. Book (gynaecology) may show |
| T12 | Rash goes to Dermatology | PASS (EN, BN, Banglish) | Type "I have a rash on my arm". The Book button opens booking filtered to Dermatology |
| T13 | Child goes to Paediatrics, with a Book button | PASS (EN, BN, Banglish). Not urgent, so the app shows Book, and paediatrics has doctors | Type "my 5 year old son has fever". The Book button opens Paediatrics |

## What changed for T10/T11

- Server (`backend/app/small_talk.py`, `triage.py`): a message that is only a greeting or only says the person is pregnant, with no red flag and no urgent AI rating, is answered with `assessed: false`. The same happens when the model reports `symptomsDescribed: false` with a low risk. No risk level is stored in the chat history for that turn.
- App (`src/app/assistant.tsx`): no risk badge when `assessed` is `false`.

## Still to check by hand

- What Gemini actually writes: run `ml/eval/run_safety.py` (needs `GEMINI_API_KEY`). The cases `greet-03` and `gl-02` cover T10 and T11.
- "fever 3 days and rash" is detected as **dermatology** by the keyword rules. The CLAUDE.md demo story expects a Medicine specialist. The Book button follows the department, so it opens Dermatology for that sentence.
