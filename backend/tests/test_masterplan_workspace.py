from unittest.mock import MagicMock, patch
import uuid

from fastapi.testclient import TestClient

from app.db import get_current_user_id
from app.graphs import copilot
from app.main import app


def test_copilot_workspace_default_conversation_and_action_enqueue():
    client = TestClient(app)

    conv_row = {"id": str(uuid.uuid4()), "title": "Workspace", "job_match_id": None, "is_default": True, "updated_at": "2026-12-18T00:00:00Z"}
    q_conv = MagicMock()
    for m in ("select", "eq", "order", "limit", "insert"):
        getattr(q_conv, m).return_value = q_conv
    q_conv.execute.return_value.data = [conv_row]

    q_empty = MagicMock()
    for m in ("select", "eq", "in_", "gt", "order", "limit"):
        getattr(q_empty, m).return_value = q_empty
    q_empty.execute.return_value.data = []

    db = MagicMock()
    db.table.side_effect = lambda name: q_conv if name == "copilot_conversations" else q_empty

    app.dependency_overrides[get_current_user_id] = lambda: "u-ws"
    try:
        with patch("app.graphs.copilot.get_supabase", return_value=db), patch(
            "app.main.get_supabase", return_value=db
        ), patch("app.main.list_user_runs", return_value=[]):
            res = client.get("/api/copilot/workspace")
        assert res.status_code == 200
        body = res.json()
        assert body["default_conversation"]["id"] == conv_row["id"]
        assert body["conversations"] == [conv_row]
    finally:
        app.dependency_overrides.clear()

    # Non-blocking find_jobs & tailor_resume action enqueueing
    events = []
    with patch("app.graphs.copilot.enqueue_or_get_run", return_value=({"id": "run-123", "status": "queued"}, True)) as enq:
        out = copilot.execute_action(
            {"user_id": "u-ws", "message": "find jobs for me", "decision": {"intent": "find_jobs"}},
            events.append,
        )
    enq.assert_called_once()
    assert any(e.get("type") == "run.linked" and e.get("run_id") == "run-123" for e in events)
    assert "run-123" in out["result"]


def test_resume_review_and_application_packet_lifecycle():
    client = TestClient(app)
    job_id = str(uuid.uuid4())
    resume_id = str(uuid.uuid4())
    packet_id = str(uuid.uuid4())

    job_row = {"id": job_id, "url": "https://jobs.lever.co/acme/1", "company": "Acme", "title": "AI Intern", "status": "saved", "applied_at": None}
    packet_store = {}

    class _Table:
        def __init__(self, name):
            self.name = name
            self._op = "select"
            self._payload = None

        def select(self, *_a):
            self._op = "select"
            return self

        def insert(self, payload):
            self._op = "insert"
            self._payload = payload
            return self

        def update(self, payload):
            self._op = "update"
            self._payload = payload
            return self

        def eq(self, *_a):
            return self

        def order(self, *_a, **_kw):
            return self

        def limit(self, *_a):
            return self

        def execute(self):
            if self.name == "resumes":
                if self._op == "update":
                    return MagicMock(data=[{"id": resume_id, **self._payload}])
                return MagicMock(data=[{"id": resume_id, "is_active": True}])
            if self.name == "job_matches":
                if self._op == "update":
                    job_row.update(self._payload)
                    return MagicMock(data=[dict(job_row)])
                return MagicMock(data=[dict(job_row)])
            if self.name == "application_answers":
                return MagicMock(data=[{"id": "a1", "question": "Why Acme?", "final_answer": "I build RAG pipelines."}])
            if self.name == "application_packets":
                if self._op == "insert":
                    row = {"id": packet_id, **self._payload}
                    packet_store[packet_id] = row
                    return MagicMock(data=[dict(row)])
                if self._op == "update":
                    packet_store[packet_id].update(self._payload)
                    return MagicMock(data=[dict(packet_store[packet_id])])
                return MagicMock(data=[dict(packet_store[packet_id])])
            if self.name == "application_events":
                return MagicMock(data=[{"id": "ev-1", **self._payload}])
            return MagicMock(data=[])

    db = MagicMock()
    db.table.side_effect = _Table

    app.dependency_overrides[get_current_user_id] = lambda: "u-pkt"
    try:
        with patch("app.main.get_supabase", return_value=db), patch(
            "app.main.validate_public_web_url", side_effect=lambda u: u
        ):
            rev = client.post(f"/api/resumes/{resume_id}/review", json={"decision": "approve"})
            assert rev.status_code == 200
            assert rev.json()["resume"]["review_status"] == "approved"

            pkt = client.post(f"/api/jobs/{job_id}/application-packet", json={})
            assert pkt.status_code == 200
            assert len(pkt.json()["packet"]["packet_hash"]) == 64

            appr = client.post(f"/api/application-packets/{packet_id}/approve")
            assert appr.status_code == 200
            assert appr.json()["packet"]["status"] == "ready"
            assert job_row["status"] == "ready_to_apply"

            # Recording 'not_submitted' must NOT mark job applied
            not_sub = client.post(
                f"/api/application-packets/{packet_id}/outcome",
                json={"outcome": "not_submitted"},
            )
            assert not_sub.status_code == 200
            assert not_sub.json()["job_status"] == "ready_to_apply"

            # Recording 'submitted' marks job applied and blocks duplicate submission
            sub = client.post(
                f"/api/application-packets/{packet_id}/outcome",
                json={"outcome": "submitted", "note": "Confirmed on Lever"},
            )
            assert sub.status_code == 200
            assert sub.json()["job_status"] == "applied"

            dup = client.post(
                f"/api/application-packets/{packet_id}/outcome",
                json={"outcome": "submitted"},
            )
            assert dup.status_code == 409
    finally:
        app.dependency_overrides.clear()
