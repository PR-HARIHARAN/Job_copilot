from unittest.mock import MagicMock, patch
import uuid

from fastapi.testclient import TestClient

from app.db import get_current_user_id
from app.graphs import copilot
from app.main import app


def test_edit_search_preferences_updates_only_pending_owned_proposal(rest_db):
    client = TestClient(app)
    plans = rest_db.rows["copilot_proposals"]
    for owner, status, expiry in [
        ("owner", "pending", "2099"), ("other", "pending", "2099"),
        ("owner", "applied", "2099"), ("owner", "pending", "2000"),
        ("owner", "pending", "2099"),
    ]:
        plans.append({
            "id": str(uuid.uuid4()), "user_id": owner, "action": "find_jobs",
            "expires_at": f"{expiry}-01-01T00:00:00+00:00", "status": status,
            "payload": {"search_preferences": {"existing": True}},
        })
    filters = {"target_roles": [" Engineer ", "Engineer"], "preferred_locations": ["Remote"],
               "years_experience": 2, "min_compensation": "1000"}
    app.dependency_overrides[get_current_user_id] = lambda: "owner"
    try:
        with patch("app.main.get_supabase", return_value=rest_db.client):
            for plan, expected in zip(plans, [200, 404, 409, 409]):
                path = f"/api/copilot/proposals/{plan['id']}/search-preferences"
                assert client.patch(path, json=filters).status_code == expected
    finally:
        app.dependency_overrides.pop(get_current_user_id, None)

    updates = [req.url.params for req in rest_db.requests if req.method == "PATCH"]
    assert updates
    for params in updates:
        assert params["user_id"] == "eq.owner"
        assert params["action"] == "eq.find_jobs" and params["status"] == "eq.pending"
        assert params["expires_at"].startswith("gt.")
    assert plans[0]["payload"] == {**filters, "target_roles": ["Engineer"],
                                   "search_preferences": {"existing": True}}
    assert all(p["payload"] == {"search_preferences": {"existing": True}} for p in plans[1:])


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

    # Resume tailoring queues a draft without blocking chat.
    events = []
    with patch("app.graphs.copilot.enqueue_or_get_run", return_value=({"id": "run-123", "status": "queued"}, True)) as enq:
        out = copilot.execute_action(
            copilot.CopilotState(user_id="u-ws", conversation_id="chat", message="Tailor my resume",
                                 job_match_id="job-1", decision=copilot.Decision(intent="tailor_resume")),
            events.append,
        )
    enq.assert_called_once()
    assert any(e.get("type") == "run.linked" and e.get("run_id") == "run-123" for e in events)
    assert "run-123" in out["result"]


def test_find_jobs_requires_review_before_enqueue():
    proposal_id = str(uuid.uuid4())
    profile = {"target_roles": ["AI Engineer"], "preferred_locations": ["Remote"],
               "years_experience": 1, "min_compensation": "", "search_preferences": {}}
    stored = {"id": proposal_id, "action": "find_jobs", "payload": None,
              "status": "pending", "expires_at": "2099-01-01T00:00:00+00:00"}

    class Table:
        def __init__(self, name):
            self.name = name
            self.operation = "select"
            self.value = None

        def select(self, *_args): return self
        def eq(self, *_args): return self
        def limit(self, *_args): return self
        def maybe_single(self): return self
        def insert(self, value): self.operation, self.value = "insert", value; return self
        def update(self, value): self.operation, self.value = "update", value; return self

        def execute(self):
            if self.name == "user_profiles": return MagicMock(data=profile)
            if self.operation == "insert":
                stored["payload"] = self.value["payload"]
                return MagicMock(data=[dict(stored)])
            if self.operation == "update":
                stored.update(self.value)
                return MagicMock(data=[dict(stored)])
            return MagicMock(data=[dict(stored)])

    db = MagicMock()
    db.table.side_effect = Table
    events = []
    with patch("app.graphs.copilot.get_supabase", return_value=db), patch(
        "app.graphs.copilot.enqueue_or_get_run"
    ) as enqueue:
        answer = copilot.propose(copilot.CopilotState(
            user_id="u-search", conversation_id=str(uuid.uuid4()), message="Find jobs",
            decision=copilot.Decision(intent="find_jobs"),
        ), events.append)
        enqueue.assert_not_called()
    assert "No listings have been searched" in answer["result"]
    assert stored["payload"]["target_roles"] == ["AI Engineer"]
    assert any(event.get("type") == "proposal" for event in events)

    client = TestClient(app)
    app.dependency_overrides[get_current_user_id] = lambda: "u-search"
    try:
        run_id = str(uuid.uuid4())
        db.rpc.return_value.execute.return_value.data = {"status": "applied", "run_id": run_id}
        with patch("app.main.get_supabase", return_value=db), patch("app.main.enqueue_or_get_run") as enqueue:
            response = client.post(f"/api/copilot/proposals/{proposal_id}/resolve", json={"approve": True})
        assert response.status_code == 200
        assert response.json()["result"] == {"status": "applied", "run_id": run_id}
        db.rpc.assert_called_once_with("resolve_search_proposal", {
            "p_proposal_id": str(proposal_id), "p_user_id": "u-search", "p_approve": True,
        })
        enqueue.assert_not_called()
    finally:
        app.dependency_overrides.clear()


def test_resume_review_and_application_packet_lifecycle():
    client = TestClient(app)
    job_id = str(uuid.uuid4())
    resume_id = str(uuid.uuid4())
    packet_id = str(uuid.uuid4())

    job_row = {"id": job_id, "url": "https://jobs.lever.co/acme/1", "company": "Acme", "title": "AI Intern", "status": "saved", "applied_at": None}
    packet_store = {}
    resume = {"id": resume_id, "is_active": True, "review_status": "rejected",
              "updated_at": "2026-01-01T00:00:00Z", "name": "My resume"}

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
                    resume.update(self._payload)
                return MagicMock(data=[resume.copy()])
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
            blocked = client.post(f"/api/jobs/{job_id}/application-packet", json={})
            assert blocked.status_code == 409
            assert not packet_store

            rev = client.post(f"/api/resumes/{resume_id}/review", json={"decision": "approve"})
            assert rev.status_code == 200
            assert rev.json()["resume"]["review_status"] == "approved"

            destination = job_row["url"]
            job_row["url"] = "manual://u-pkt/pasted"
            missing = client.post(f"/api/jobs/{job_id}/application-packet", json={})
            assert missing.status_code == 400 and not packet_store
            pkt = client.post(f"/api/jobs/{job_id}/application-packet", json={"destination_url": destination})
            assert pkt.json()["packet"]["destination_url"] == destination
            assert pkt.json()["packet"]["posting_url"] == job_row["url"]
            assert pkt.status_code == 200
            assert len(pkt.json()["packet"]["packet_hash"]) == 64

            packet = pkt.json()["packet"]
            assert packet["resume_name"] == resume["name"]
            assert packet["resume_updated_at"] == resume["updated_at"]
            assert packet["answers_snapshot"][0]["answer"] == "I build RAG pipelines."

            # Actual transaction and tracker state assertions live in packet_review.sql.
            db.rpc.return_value.execute.return_value.data = {"error": "Answers changed."}
            stale = client.post(f"/api/application-packets/{packet_id}/approve")
            assert stale.status_code == 409
            assert job_row["status"] == "saved"
            db.rpc.assert_called_once_with("review_application_packet", {
                "p_user_id": "u-pkt", "p_packet_id": packet_id, "p_action": "ready",
                "p_receipt_url": "", "p_note": "",
            })
            db.rpc.return_value.execute.return_value.data = {"packet": {**packet, "status": "ready"}}
            assert client.post(f"/api/application-packets/{packet_id}/approve").json()["packet"]["status"] == "ready"
            db.rpc.return_value.execute.return_value.data = {"error": "Already submitted."}
            dup = client.post(f"/api/application-packets/{packet_id}/outcome", json={"outcome": "submitted"})
            assert dup.status_code == 409
            assert db.rpc.call_args.args[1]["p_action"] == "submitted"
    finally:
        app.dependency_overrides.clear()
