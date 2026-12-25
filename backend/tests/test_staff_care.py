"""Everyone may need a doctor: staff (front desk, doctor, hospital admin, super admin) book their own serial through
the agent like a patient. Their cards carry no link to a patient screen (staff cannot open those), and the system
prompt tells the model not to refuse them nor to call itself the admin.
"""
import pytest

from app import agent, agent_tools, db

from test_agent import Script, _stage_booking, call, client, say, send  # noqa: F401  (client is a fixture)
from test_real_data import _login

PATIENT, DOCTOR, DESK, ADMIN, SUPER = ("01711000001", "01711000002", "01711000003", "01711000005", "01711000006")
CARE_TOOLS = {"symptom_triage", "search_doctors", "get_slots", "book_serial", "cancel_serial", "my_serials", "queue_status"}


def test_every_role_has_the_doctor_tools():
    for role in agent_tools.ROLES:
        assert CARE_TOOLS <= {t.name for t in agent_tools.tools_for(role)}, role
    # Other patient-only tools stay with patients.
    assert "hold_bed" not in {t.name for t in agent_tools.tools_for("hospitalAdmin")}


@pytest.mark.parametrize("phone", [ADMIN, DESK, DOCTOR, SUPER])
def test_staff_book_their_own_serial_without_patient_screen_links(client, monkeypatch, phone):
    who = _login(client, phone)
    action, day, time = _stage_booking(client, monkeypatch, who)
    assert "route" not in (action["card"] or {})
    r = client.post(f"/v1/agent/confirm/{action['id']}", headers=who)
    assert r.status_code == 200, r.text
    card = r.json()["card"]
    assert card["type"] == "serial" and card["date"] == day and card["time"] == time and "route" not in card
    mine = client.get("/v1/appointments/mine", headers=who).json()
    assert any(a["date"] == day and a["time"] == time for a in mine)
    assert db.get_db().queue.find_one({"patientUserId": phone, "date": day, "time": time})


def test_patient_cards_still_link_to_their_screens(client, monkeypatch):
    patient = _login(client, PATIENT)
    action, _, _ = _stage_booking(client, monkeypatch, patient)
    card = client.post(f"/v1/agent/confirm/{action['id']}", headers=patient).json()["card"]
    assert card["route"] == "/(tabs)/serials"


def test_staff_prompt_says_help_with_a_doctor_and_not_to_claim_the_role(client, monkeypatch):
    script = Script(say("ok"))
    monkeypatch.setattr(agent, "call_model", script)
    send(client, _login(client, ADMIN), "book Dr. Karim for tomorrow", language="en")
    system = script.calls[0]["system"]
    assert "book_serial" in system and "Never refuse because of their role" in system
    assert 'never say "I am the hospital admin"' in system
    assert "book_serial" in script.calls[0]["tools"]


@pytest.mark.parametrize("phone", [ADMIN, DESK, DOCTOR])
def test_staff_red_flag_shows_999_at_once_but_never_blocks_their_work(client, monkeypatch, phone):
    script = Script(say("এখনই ৯৯৯-এ কল করুন।"))
    monkeypatch.setattr(agent, "call_model", script)
    r = send(client, _login(client, phone), "amar buke onek betha, shash nite parchi na")
    assert r.status_code == 200
    body = r.json()
    assert body["requiresUrgentCare"] is True and body["emergencyNumber"] == "999"  # the app shows the 999 button
    assert script.calls, "staff still get the agent (they may be typing about a patient)"
    assert "RED-FLAG WORDS" in script.calls[0]["system"] and "to call 999 now" in script.calls[0]["system"]
    assert db.get_db().emergency_alerts.count_documents({}) == 0  # no alert to the front desk for staff messages


def test_staff_task_without_red_flags_has_no_999(client, monkeypatch):
    monkeypatch.setattr(agent, "call_model", Script(say("ok")))
    body = send(client, _login(client, DESK), "ajker queue dekhao").json()
    assert not body.get("requiresUrgentCare") and "emergencyNumber" not in body
