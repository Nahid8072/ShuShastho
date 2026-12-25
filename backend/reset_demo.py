"""Reset demo data to the starting state (Dr. Karim serving #12, next booking #17):

    python -X utf8 reset_demo.py            # before a rehearsal or the stage demo
    python -X utf8 reset_demo.py --chats    # also clear the seeded demo accounts' saved AI chats

Drops the catalog, queues, bookings, pharmacies, beds, ambulances, alerts, queue notices and the clinical records
(prescriptions, pharmacy orders, check-ins, lab reports, patient-doctor chats), then reseeds them. User accounts
and sessions are kept, and doctors who signed up get their bookable doctor back (seed() recreates it from their profile). AI chats are
kept unless --chats is given, and then only those of the seeded demo accounts (phones 01711000001-06).
Works on the database in backend/.env (MONGODB_URI); see docs/DATA_LIFECYCLE.md.
"""
import sys

from app.accounts import DEMO_USERS
from app.db import get_db
from app.seed import seed

RESET = (
    # catalog and queues
    "hospitals", "departments", "doctors", "chambers", "queue", "queue_state", "counters", "notifications",
    # clinical records
    "medicines", "pharmacies", "prescriptions", "pharmacy_orders", "checkins", "reports", "care_chats",
    # emergency
    "bed_hospitals", "bed_requests", "ambulances", "ambulance_requests", "emergency_alerts",
    "mass_incidents",
)


def reset(db, chats: bool = False) -> bool:
    """Drop the demo collections and reseed them. Returns True when seed() added data."""
    for name in RESET:
        db[name].drop()
    if chats:
        db.conversations.delete_many({"userId": {"$in": [u["phone"] for u in DEMO_USERS]}})
    return seed()


if __name__ == "__main__":
    print("Reseeded" if reset(get_db(), chats="--chats" in sys.argv[1:]) else "Nothing seeded")
