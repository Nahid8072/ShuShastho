"""Reset demo data to the starting state (Dr. Farhana serving #12, next booking #17):  python -X utf8 reset_demo.py

Drops the catalog, queues, bookings, pharmacies and the clinical records (prescriptions, pharmacy orders,
check-ins, lab reports), then reseeds them. User accounts are kept, and doctors who
signed up get their bookable doctor back (seed() recreates it from their profile).
"""
from app.db import get_db
from app.seed import seed

db = get_db()
for name in ("hospitals", "departments", "doctors", "chambers", "queue", "pharmacies", "queue_state", "counters",
             "medicines", "prescriptions", "pharmacy_orders", "checkins", "reports", "ambulances", "ambulance_requests"):
    db[name].drop()
print("Reseeded" if seed() else "Nothing seeded")
