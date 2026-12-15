"""Make the six demo logins real, approved MongoDB accounts, linked to real records, so judges can log in on the
live site with the demo password (the login screen shows no hint: give judges the phones and password).

    cd backend
    python -X utf8 scripts/seed_demo_users.py --dry-run    # show what would change, write nothing
    python -X utf8 scripts/seed_demo_users.py              # apply
    python -X utf8 scripts/seed_demo_users.py --keep-passwords   # apply, but leave changed passwords alone

Accounts (fictional people, from app.accounts.DEMO_USERS, the list server start-up also seeds):
    01711000001 patient · 01711000002 doctor · 01711000003 receptionist · 01711000004 pharmacist
    01711000005 hospitalAdmin · 01711000006 superAdmin
They log in like any account (phone as 01711000001, +8801711000001 or 8801711000001, or email, plus password):
same "users" document shape and the same scrypt hashing as sign-up (app.accounts.hash_password).

What it makes sure of (idempotent: matched by phone; a second run changes nothing):
- Each account exists with its role, fictional name and approval "approved"; the password is the demo password
  (unless --keep-passwords). Other profile edits are left as they are.
- Doctor -> doctor "doctor-farhana" (bookable: chamber + visiting times) at hospital "dhaka-medicare", department
  "medicine". Receptionist and hospital admin -> hospitalId "dhaka-medicare". Pharmacist -> pharmacy "rahman".
  Any of these records that is missing is created from the fictional seed catalog (app.catalog, app.care).
Uses the database in backend/.env (MONGODB_URI). Prints no passwords, hashes or connection details.
"""
import argparse
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # backend/, so "app" imports when run as a script

from app.accounts import DEMO_PASSWORD, DEMO_USERS, ensure_indexes, hash_password, verify_password  # noqa: E402
from app.care import PHARMACIES  # noqa: E402
from app.catalog import DEPARTMENTS, DOCTORS, HOSPITALS, bookable_doctor  # noqa: E402

HOSPITAL_ID = "dhaka-medicare"
DEPARTMENT_ID = "medicine"
DOCTOR_ID = "doctor-farhana"
PHARMACY_ID = "rahman"
HOSPITAL_NAME = next(h["name"]["en"] for h in HOSPITALS if h["_id"] == HOSPITAL_ID)
PHARMACY_NAME = next(p["name"]["en"] for p in PHARMACIES if p["_id"] == PHARMACY_ID)
DOCTOR_PHONE = next(u["phone"] for u in DEMO_USERS if u["role"] == "doctor")
# Emails of the earlier demo cast (Rahim, Farhana, Sabrina): replaced by the current demo email; any other is kept.
RETIRED_EMAILS = {"rahim@example.com", "farhana@example.com", "sabrina@example.com"}

# Profile fields this script owns; anything else a person edited stays.
LINKS = {
    "doctor": {"hospitalId": HOSPITAL_ID, "departmentId": DEPARTMENT_ID},
    "receptionist": {"hospitalId": HOSPITAL_ID, "organization": HOSPITAL_NAME},
    "hospitalAdmin": {"hospitalId": HOSPITAL_ID, "organization": HOSPITAL_NAME},
    "pharmacist": {"pharmacyId": PHARMACY_ID, "organization": PHARMACY_NAME},
}


def _by_id(items: list[dict], _id: str) -> dict:
    return next(dict(i) for i in items if i["_id"] == _id)


def target_profile(demo: dict) -> dict:
    return {**demo, **LINKS.get(demo["role"], {}), "approval": "approved"}


def _record_changes(db) -> list[tuple[str, str, dict, dict]]:
    """(collection, _id, filter-free description, update) for the linked records. update {} = insert the doc."""
    out = []
    for name, _id, source in (("hospitals", HOSPITAL_ID, HOSPITALS), ("departments", DEPARTMENT_ID, DEPARTMENTS),
                              ("pharmacies", PHARMACY_ID, PHARMACIES)):
        if db[name].find_one({"_id": _id}, {"_id": 1}) is None:
            out.append((name, _id, {"insert": _by_id(source, _id)}, {}))
    doctor = db.doctors.find_one({"_id": DOCTOR_ID})
    seed_doctor = _by_id(DOCTORS, DOCTOR_ID)
    if doctor is None:
        out.append(("doctors", DOCTOR_ID, {"insert": {**seed_doctor, "userId": DOCTOR_PHONE}}, {}))
    else:
        fix = {}
        if doctor.get("userId") != DOCTOR_PHONE:
            fix["userId"] = DOCTOR_PHONE
        if doctor.get("hospitalId") != HOSPITAL_ID:
            fix["hospitalId"] = HOSPITAL_ID
        if doctor.get("departmentId") != DEPARTMENT_ID:
            fix["departmentId"] = DEPARTMENT_ID
        if not doctor.get("chambers"):
            fix["chambers"] = seed_doctor["chambers"]
        if not doctor.get("slotTimes"):
            fix["slotTimes"] = seed_doctor["slotTimes"]
        for key in ("name", "initials"):  # the demo doctor's display name follows the catalog (Dr. Karim)
            if doctor.get(key) != seed_doctor[key]:
                fix[key] = seed_doctor[key]
        if fix:
            out.append(("doctors", DOCTOR_ID, {}, fix))
    return out


def plan(db, keep_passwords: bool = False) -> list[dict]:
    """Everything that would change, without writing. Each item: kind, target, fields (names/values, no secrets)."""
    actions: list[dict] = []
    for name, _id, insert, fix in _record_changes(db):
        if insert:
            actions.append({"kind": "insert", "collection": name, "id": _id, "doc": insert["insert"]})
        else:
            actions.append({"kind": "update", "collection": name, "id": _id, "set": fix})

    for demo in DEMO_USERS:
        phone, want = demo["phone"], target_profile(demo)
        user = db.users.find_one({"_id": phone})
        if user is None:
            email = want.get("email", "")
            if email and db.users.find_one({"emailLower": email.lower()}, {"_id": 1}):
                want = {**want, "email": ""}  # another account already uses this email: phone login still works
            actions.append({"kind": "insert", "collection": "users", "id": phone, "role": want["role"], "profile": want})
            continue
        profile = user.get("profile", {})
        changes: dict = {}
        if user.get("role") != want["role"]:
            changes["role"] = want["role"]
        for key in ("role", "name", "gender", "phone", "approval", *LINKS.get(demo["role"], {})):
            if profile.get(key) != want[key]:
                changes[f"profile.{key}"] = want[key]
        email = want.get("email", "")
        current = profile.get("email", "").strip().lower()
        if email and current != email.lower() and (not current or current in RETIRED_EMAILS) and not db.users.find_one(
                {"emailLower": email.lower(), "_id": {"$ne": phone}}, {"_id": 1}):
            changes["profile.email"] = email
            changes["emailLower"] = email.lower()
        password = not keep_passwords and not verify_password(DEMO_PASSWORD, user.get("passwordHash", ""))
        if changes or password:
            actions.append({"kind": "update", "collection": "users", "id": phone, "role": want["role"],
                            "set": changes, "password": password, "before": {k: _get(user, k) for k in changes}})
    return actions


def _get(doc: dict, dotted: str):
    for part in dotted.split("."):
        doc = doc.get(part) if isinstance(doc, dict) else None
    return doc


def apply(db, actions: list[dict]) -> None:
    if not any(i.get("key") == [("emailLower", 1)] for i in db.users.index_information().values()):
        ensure_indexes()  # one account per email, as sign-up expects (normally made by server start-up)
    now = datetime.now(timezone.utc)
    for a in actions:
        if a["collection"] == "users" and a["kind"] == "insert":
            profile = a["profile"]
            db.users.update_one({"_id": a["id"]}, {"$setOnInsert": {
                "emailLower": profile.get("email", "").lower() or None, "role": a["role"],
                "passwordHash": hash_password(DEMO_PASSWORD), "profile": profile, "createdAt": now}}, upsert=True)
        elif a["collection"] == "users":
            update = dict(a["set"])
            if a["password"]:
                update["passwordHash"] = hash_password(DEMO_PASSWORD)
            db.users.update_one({"_id": a["id"]}, {"$set": update})
        elif a["kind"] == "insert":
            fields = {k: v for k, v in a["doc"].items() if k != "_id"}
            db[a["collection"]].update_one({"_id": a["id"]}, {"$setOnInsert": fields}, upsert=True)
        else:
            db[a["collection"]].update_one({"_id": a["id"]}, {"$set": a["set"]})


def describe(actions: list[dict], db) -> list[str]:
    """Readable report: phone, role, name, what changes. Never a password or hash."""
    lines = []
    for demo in DEMO_USERS:
        mine = [a for a in actions if a["collection"] == "users" and a["id"] == demo["phone"]]
        head = f"{demo['phone']}  {demo['role']:<13} {demo['name']:<20}"
        if not mine:
            lines.append(f"{head} OK, nothing to change")
            continue
        a = mine[0]
        if a["kind"] == "insert":
            p = a["profile"]
            links = ", ".join(f"{k}={p[k]}" for k in LINKS.get(demo["role"], {})) or "-"
            lines.append(f"{head} INSERT  approval=approved, links: {links}, password=demo password")
            continue
        parts = [f"{k}: {a['before'][k]!r} -> {v!r}" for k, v in a["set"].items()]
        if a["password"]:
            parts.append("password: does not match the demo password -> reset to the demo password")
        lines.append(f"{head} UPDATE  " + "; ".join(parts))
    for a in actions:
        if a["collection"] == "users":
            continue
        if a["kind"] == "insert":
            lines.append(f"{a['collection']}/{a['id']}: INSERT from the fictional seed catalog")
        else:
            lines.append(f"{a['collection']}/{a['id']}: UPDATE " + ", ".join(f"{k}" for k in a["set"]))
    doctor = db.doctors.find_one({"_id": DOCTOR_ID})
    linked = [f"{DOCTOR_ID}: " + ("bookable" if doctor and bookable_doctor(doctor) else "missing or not bookable (fixed by this run)")]
    lines.append("Links: " + "; ".join(linked) + f"; hospital {HOSPITAL_ID}; pharmacy {PHARMACY_ID}")
    return lines


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Create or fix the six demo accounts in MongoDB.")
    parser.add_argument("--dry-run", action="store_true", help="show what would change and write nothing")
    parser.add_argument("--keep-passwords", action="store_true", help="do not reset changed demo passwords")
    args = parser.parse_args(argv)

    from app.db import get_db
    try:
        db = get_db()
        db.command("ping")
    except Exception as exc:  # the message may contain the host name: print only the type
        print(f"Cannot reach MongoDB ({type(exc).__name__}). Check MONGODB_URI in backend/.env.")
        return 1

    actions = plan(db, keep_passwords=args.keep_passwords)
    print(("DRY RUN: nothing is written.\n" if args.dry_run else "") + "\n".join(describe(actions, db)))
    if not actions:
        print("Nothing to do: all six demo accounts are approved, linked and use the demo password.")
        return 0
    if args.dry_run:
        print(f"{len(actions)} change(s) would be made. Run again without --dry-run to apply.")
        return 0
    apply(db, actions)
    left = plan(db, keep_passwords=args.keep_passwords)
    print(f"Applied {len(actions)} change(s)." + (" Check again: some changes did not apply." if left else " Verified."))
    return 0 if not left else 2


if __name__ == "__main__":
    sys.exit(main())
