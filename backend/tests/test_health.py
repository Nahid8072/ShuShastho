"""GET /health: {"ok": true} when MongoDB answers a ping, 503 with {"ok": false} when it does not.

Run from backend/:  python -X utf8 -m pytest
MongoDB is replaced by a fake here, so the tests need no database and no .env.
"""

import pytest
from fastapi.testclient import TestClient

from app import main


class _FakeDb:
    def __init__(self, fail: bool):
        self.fail = fail
        self.commands: list[str] = []

    def command(self, name: str):
        self.commands.append(name)
        if self.fail:
            raise ConnectionError("no route to MongoDB")
        return {"ok": 1.0}


@pytest.fixture
def client():
    # Not used as a context manager, so the lifespan (seeding MongoDB) does not run.
    return TestClient(main.app)


def test_health_ok_pings_mongo(client, monkeypatch):
    db = _FakeDb(fail=False)
    monkeypatch.setattr(main, "get_db", lambda: db)

    response = client.get("/health")

    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert db.commands == ["ping"]


def test_health_reports_mongo_down(client, monkeypatch):
    monkeypatch.setattr(main, "get_db", lambda: _FakeDb(fail=True))

    response = client.get("/health")

    assert response.status_code == 503
    body = response.json()
    assert body["ok"] is False
    assert "MongoDB unreachable" in body["error"]["message"]
