import asyncio
from datetime import datetime, timedelta, timezone
import json
import time
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
import uuid

import pytest

from fastapi.testclient import TestClient

from app.db import get_current_user_id
from app.main import app
from app.services import run_manager
from app.services.run_manager import (
    DurableWorker,
    append_run_event,
    cancel_run,
    enqueue_or_get_run,
    execute_claimed_run,
    subscribe_run_sse,
)


class _InMemoryDurableDB:
    """In-memory Postgres/RPC harness modeling partial unique indexes, FOR UPDATE SKIP LOCKED claims, and event cursors."""

    def __init__(self) -> None:
        self.runs: dict[str, dict] = {}
        self.events: list[dict] = []
        self._event_seq = 0
        self.profiles: list[dict] = []

    def table(self, name: str):
        return _TableQuery(self, name)

    def rpc(self, fn_name: str, params: dict):
        return _RpcCall(self, fn_name, params)


class _RpcCall:
    def __init__(self, db: _InMemoryDurableDB, fn_name: str, params: dict) -> None:
        self.db = db
        self.fn_name = fn_name
        self.params = params

    def execute(self):
        if self.fn_name == "append_workflow_run_event":
            self.db._event_seq += 1
            row = {
                "id": self.db._event_seq,
                "run_id": self.params["p_run_id"],
                "user_id": self.params["p_user_id"],
                "event_type": self.params["p_event_type"],
                "payload": self.params["p_payload"],
                "created_at": datetime.now(timezone.utc).isoformat(),
            }
            self.db.events.append(row)
            max_keep = max(20, int(self.params.get("p_max_events") or 200))
            run_events = [e for e in self.db.events if e["run_id"] == row["run_id"]]
            if len(run_events) > max_keep:
                drop_ids = {e["id"] for e in run_events[: len(run_events) - max_keep]}
                self.db.events = [e for e in self.db.events if e["id"] not in drop_ids]
            return MagicMock(data=[row])

        if self.fn_name == "claim_next_workflow_run":
            worker_id = self.params["p_worker_id"]
            lease_sec = int(self.params.get("p_lease_seconds") or 60)
            now = datetime.now(timezone.utc)

            # Fail expired-deadline or retry-exhausted runs visibly
            for row in sorted(self.db.runs.values(), key=lambda r: r["created_at"]):
                deadline = run_manager._parse_iso(row.get("deadline_at"))
                leased_until = run_manager._parse_iso(row.get("leased_until"))
                expired_lease = row["status"] == "running" and leased_until and leased_until <= now
                deadline_hit = deadline and deadline <= now
                if (expired_lease and row["attempt_count"] >= row["max_attempts"]) or (
                    row["status"] in ("queued", "running") and deadline_hit
                ):
                    msg = (
                        "Run exceeded execution deadline before completing."
                        if deadline_hit
                        else "Run exhausted maximum retry attempts after worker interruption."
                    )
                    row["status"] = "failed"
                    row["error"] = msg
                    row["leased_until"] = None
                    row["finished_at"] = now.isoformat()
                    self.db.rpc(
                        "append_workflow_run_event",
                        {
                            "p_run_id": row["id"],
                            "p_user_id": row["user_id"],
                            "p_event_type": "error",
                            "p_payload": {"step": "error", "status": "error", "run_id": row["id"], "message": msg},
                            "p_max_events": 200,
                        },
                    ).execute()

            # Claim earliest eligible queued OR crashed-lease running row
            candidates = []
            for row in self.db.runs.values():
                if row.get("cancel_requested"):
                    continue
                deadline = run_manager._parse_iso(row.get("deadline_at"))
                if deadline and deadline <= now:
                    continue
                leased_until = run_manager._parse_iso(row.get("leased_until"))
                eligible_running = (
                    row["status"] == "running"
                    and (leased_until is None or leased_until <= now)
                    and row["attempt_count"] < row["max_attempts"]
                )
                if (row["status"] == "queued" and (leased_until is None or leased_until <= now)) or eligible_running:
                    candidates.append(row)

            if not candidates:
                return MagicMock(data=[])
            candidates.sort(key=lambda r: (0 if r["status"] == "running" else 1, r["created_at"]))
            chosen = candidates[0]
            chosen["status"] = "running"
            chosen["attempt_count"] = int(chosen.get("attempt_count") or 0) + 1
            chosen["lease_owner"] = worker_id
            chosen["leased_until"] = (now + timedelta(seconds=lease_sec)).isoformat()
            chosen["heartbeat_at"] = now.isoformat()
            chosen["started_at"] = chosen.get("started_at") or now.isoformat()
            chosen["updated_at"] = now.isoformat()
            return MagicMock(data=[dict(chosen)])

        return MagicMock(data=[])


class _TableQuery:
    def __init__(self, db: _InMemoryDurableDB, table: str) -> None:
        self.db = db
        self.table = table
        self._op = "select"
        self._payload = None
        self._filters: list[tuple[str, str, object]] = []
        self._order: tuple[str, bool] | None = None
        self._limit: int | None = None

    def select(self, *_args, **_kwargs):
        # PostgREST select after update controls the returned columns.
        if self._op != "update":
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

    def eq(self, col, val):
        self._filters.append(("eq", col, val))
        return self

    def neq(self, col, val):
        self._filters.append(("neq", col, val))
        return self

    def gt(self, col, val):
        self._filters.append(("gt", col, val))
        return self

    def in_(self, col, vals):
        self._filters.append(("in", col, set(vals)))
        return self

    def order(self, col, desc=False):
        self._order = (col, desc)
        return self

    def limit(self, n):
        self._limit = n
        return self

    def _matches(self, row: dict) -> bool:
        for op, col, val in self._filters:
            rv = row.get(col)
            if op == "eq" and rv != val:
                return False
            if op == "neq" and rv == val:
                return False
            if op == "gt" and not (rv > val):
                return False
            if op == "in" and rv not in val:
                return False
        return True

    def execute(self):
        if self.table == "workflow_runs":
            if self._op == "insert":
                row = dict(self._payload)
                now_iso = datetime.now(timezone.utc).isoformat()
                row.setdefault("created_at", now_iso)
                row.setdefault("updated_at", now_iso)
                row.setdefault("result", {})
                row.setdefault("error", "")
                row.setdefault("lease_owner", "")
                row.setdefault("leased_until", None)
                # Simulate unique indexes
                for existing in self.db.runs.values():
                    if (
                        row.get("active_dedup_key")
                        and existing["user_id"] == row["user_id"]
                        and existing["active_dedup_key"] == row["active_dedup_key"]
                        and existing["status"] in ("queued", "running")
                    ):
                        raise RuntimeError("23505 duplicate key workflow_runs_active_unique_idx")
                    if (
                        row.get("idempotency_key")
                        and existing["user_id"] == row["user_id"]
                        and existing["workflow_type"] == row["workflow_type"]
                        and existing["idempotency_key"] == row["idempotency_key"]
                        and existing["status"] != "cancelled"
                    ):
                        raise RuntimeError("23505 duplicate key workflow_runs_idempotency_idx")
                self.db.runs[row["id"]] = row
                return MagicMock(data=[dict(row)])

            if self._op == "update":
                updated = []
                for row in self.db.runs.values():
                    if self._matches(row):
                        row.update(dict(self._payload))
                        updated.append(dict(row))
                return MagicMock(data=updated)

            rows = [dict(r) for r in self.db.runs.values() if self._matches(r)]
            if self._order:
                col, desc = self._order
                rows.sort(key=lambda r: r.get(col) or "", reverse=desc)
            if self._limit is not None:
                rows = rows[: self._limit]
            return MagicMock(data=rows)

        if self.table == "workflow_run_events":
            rows = [dict(e) for e in self.db.events if self._matches(e)]
            if self._order:
                col, desc = self._order
                rows.sort(key=lambda r: r.get(col) or 0, reverse=desc)
            if self._limit is not None:
                rows = rows[: self._limit]
            return MagicMock(data=rows)

        if self.table == "user_profiles":
            rows = [dict(p) for p in self.db.profiles if self._matches(p)]
            return MagicMock(data=rows)

        return MagicMock(data=[])


def test_durable_run_dedup_and_idempotency_prevents_duplicate_discovery():
    db = _InMemoryDurableDB()
    def daily(day, user="user-1"):
        return enqueue_or_get_run(
            user_id=user, workflow_type="daily_pipeline", payload={"channels": ["tavily"]},
            idempotency_key=f"cron:{day}", active_dedup_key="discovery", trigger_source="cron",
        )

    with patch.object(run_manager, "get_supabase", return_value=db):
        original, created = daily("2026-12-18")
        assert created
        with pytest.raises(run_manager.RunInputConflict):
            enqueue_or_get_run(user_id="user-1", workflow_type="daily_pipeline",
                               active_dedup_key="discovery", payload={"channels": ["linkedin"]})
        manual, created = enqueue_or_get_run(
            user_id="user-1", workflow_type="daily_pipeline", active_dedup_key="discovery",
            payload={"channels": ["tavily"]},
        )
        assert not created and manual["id"] == original["id"]

        # A finished run releases the active lock. Only the date key can prevent a repeat.
        claimed = run_manager.claim_next_run("worker")
        run_manager._mark_run_succeeded(claimed, {}, {"step": "complete"})
        finished = cancel_run(claimed["id"], "user-1")
        assert finished["status"] == "succeeded" and finished["cancel_requested"] is False
        same, created = daily("2026-12-18")
        assert not created and same["id"] == original["id"] and same["status"] == "succeeded"
        tomorrow, created = daily("2026-12-19")
        assert created and tomorrow["id"] != original["id"]
        other, created = daily("2026-12-18", user="user-2")
        assert created and other["id"] != original["id"]
    assert len(db.runs) == 3


def test_worker_crash_reclaim_single_execution_and_retry_exhaustion():
    db = _InMemoryDurableDB()
    db.profiles = [{"user_id": "u-crash", "email": "u@example.com"}]

    with patch("app.services.run_manager.get_supabase", return_value=db):
        run, _ = enqueue_or_get_run(
            user_id="u-crash",
            workflow_type="daily_pipeline",
            payload={"channels": ["tavily"]},
            idempotency_key="cron:2026-12-18",
            active_dedup_key="discovery",
            max_attempts=3,
        )
        # Simulate crashed Worker A leaving running status with expired lease
        db.runs[run["id"]]["status"] = "running"
        db.runs[run["id"]]["attempt_count"] = 1
        db.runs[run["id"]]["lease_owner"] = "dead-worker"
        db.runs[run["id"]]["leased_until"] = (datetime.now(timezone.utc) - timedelta(seconds=30)).isoformat()

        dispatched = []

        def fake_dispatch(claimed_run, emit):
            dispatched.append(claimed_run["id"])
            emit({"step": "discover", "status": "done", "message": "Recovered & discovered jobs."})
            return {"jobs_found": 2, "email_status": "sent_smtp"}, {
                "step": "complete",
                "status": "done",
                "jobs_found": 2,
                "email_status": "sent_smtp",
                "message": "Done after recovery.",
            }

        w1 = DurableWorker(worker_id="restarted-worker-1", max_workers=2)
        w2 = DurableWorker(worker_id="restarted-worker-2", max_workers=2)

        with patch("app.services.run_manager._run_workflow_dispatch", side_effect=fake_dispatch):
            c1 = w1.process_once()
            c2 = w2.process_once()

    assert c1 == 1 and c2 == 0
    assert dispatched == [run["id"]]
    final_run = db.runs[run["id"]]
    assert final_run["status"] == "succeeded"
    assert final_run["attempt_count"] == 2
    assert any("Retrying interrupted run" in e["payload"].get("message", "") for e in db.events)
    assert db.events[-1]["event_type"] == "complete"

    # Retry exhaustion visibly marks run failed with terminal event
    with patch("app.services.run_manager.get_supabase", return_value=db):
        exhausted, _ = enqueue_or_get_run(
            user_id="u-exhaust",
            workflow_type="daily_pipeline",
            payload={},
            idempotency_key="manual-exhaust",
            active_dedup_key="discovery",
            max_attempts=2,
        )
        db.runs[exhausted["id"]]["status"] = "running"
        db.runs[exhausted["id"]]["attempt_count"] = 2
        db.runs[exhausted["id"]]["leased_until"] = (datetime.now(timezone.utc) - timedelta(seconds=10)).isoformat()

        w3 = DurableWorker(worker_id="sweeper", max_workers=1)
        assert w3.process_once() == 0
        assert db.runs[exhausted["id"]]["status"] == "failed"
        assert db.events[-1]["run_id"] == exhausted["id"]
        assert db.events[-1]["event_type"] == "error"


def test_cron_enqueues_durably_records_per_user_errors_and_serves_runs():
    db = _InMemoryDurableDB()
    # The SQL integration test exercises per-owner writes and conflicts. Here
    # exercise the HTTP boundary with a full page and a partial second page.
    pages = []
    def enqueue_page(fn, params):
        assert fn == "enqueue_digest_page"
        pages.append(params)
        if len(pages) == 1:
            run, _ = enqueue_or_get_run(user_id="u-ok", workflow_type="daily_pipeline",
                                        idempotency_key="cron:" + params["p_day"], trigger_source="cron")
            return SimpleNamespace(data=[
                {"owner_id": "u-ok", "outcome": "queued", "run_id": run["id"]},
                *[{"owner_id": str(i), "outcome": "reused", "run_id": str(i)} for i in range(99)],
            ])
        assert params["p_after"] == "98"
        return SimpleNamespace(data=[{"owner_id": "u-bad", "outcome": "failed"}])

    cfg = SimpleNamespace(
        is_production=False,
        CRON_SECRET="super-cron-secret",
        WORKER_MODE="disabled",
    )
    client = TestClient(app)

    with patch("app.main.get_settings", return_value=cfg), patch(
        "app.main.get_supabase", return_value=db
    ), patch("app.services.run_manager.get_supabase", return_value=db), patch(
        "app.main._wake_worker"
    ) as wake, patch.object(db, "rpc", side_effect=lambda fn, params: SimpleNamespace(
        execute=lambda: enqueue_page(fn, params)
    )):
        res = client.post(
            "/api/cron/daily-digest",
            headers={"Authorization": "Bearer super-cron-secret"},
        )
        assert res.status_code == 202
        body = res.json()
        assert body["queued"] == 1
        assert body["already_queued"] == 99
        assert len(pages) == 2 and pages[0]["p_day"] == pages[1]["p_day"]
        assert pages[0]["p_after"] is None and len(body["run_ids"]) == 100
        wake.assert_called_once()
        assert len(body["errors"]) == 1 and body["errors"][0]["user_id"] == "u-bad"

        # Inspect persisted cron run records
        runs_res = client.get(
            "/api/cron/runs",
            headers={"Authorization": "Bearer super-cron-secret"},
        )
        assert runs_res.status_code == 200
        assert len(runs_res.json()["runs"]) == 1
        assert runs_res.json()["runs"][0]["user_id"] == "u-ok"


def test_sse_reconnects_via_last_event_id():
    db = _InMemoryDurableDB()
    with patch("app.services.run_manager.get_supabase", return_value=db):
        run, _ = enqueue_or_get_run(
            user_id="u-sse",
            workflow_type="daily_pipeline",
            payload={},
            idempotency_key="sse-1",
            active_dedup_key="discovery",
        )
        run_id = run["id"]
        append_run_event(run_id, "u-sse", "plan", {"step": "plan", "status": "done", "message": "Step 1"})
        append_run_event(run_id, "u-sse", "discover", {"step": "discover", "status": "done", "message": "Step 2"})
        append_run_event(run_id, "u-sse", "analyze", {"step": "analyze", "status": "done", "message": "Step 3"})
        db.runs[run_id]["status"] = "succeeded"
        append_run_event(run_id, "u-sse", "complete", {"step": "complete", "status": "done", "message": "Done"})

    app.dependency_overrides[get_current_user_id] = lambda: "u-sse"
    client = TestClient(app)
    try:
        with patch("app.main.get_supabase", return_value=db), patch(
            "app.services.run_manager.get_supabase", return_value=db
        ):
            res = client.get(f"/api/runs/{run_id}/stream", headers={"Last-Event-ID": "2"})
        assert res.status_code == 200
        frames = [line for line in res.text.split("\n\n") if "data:" in line]
        assert len(frames) == 2
        assert "id: 3" in frames[0] and "Step 3" in frames[0]
        assert "id: 4" in frames[1] and "Done" in frames[1]
    finally:
        app.dependency_overrides.clear()


def test_only_owner_can_cancel_queued_run_and_repeated_request_is_safe():
    db = _InMemoryDurableDB()
    with patch.object(run_manager, "get_supabase", return_value=db):
        run, _ = enqueue_or_get_run(user_id="owner", workflow_type="manual_job")
        assert cancel_run(run["id"], "other") is None
        assert db.runs[run["id"]]["status"] == "queued"
        assert cancel_run(run["id"], "owner")["status"] == "cancelled"
        assert run_manager.claim_next_run("worker") is None
        assert cancel_run(run["id"], "owner")["status"] == "cancelled"
        assert [e["event_type"] for e in db.events] == ["cancelled"]


@pytest.mark.parametrize("outcome", ["heartbeat", "success", "retry", "failure"])
def test_cancel_stops_worker_even_between_heartbeats(outcome):
    db = _InMemoryDurableDB()
    cfg = SimpleNamespace(WORKER_LEASE_SECONDS=60, WORKER_HEARTBEAT_SECONDS=3, MAX_RUN_EVENTS_PER_RUN=200)
    steps = []

    def dispatch(run, emit):
        cancel_run(run["id"], run["user_id"])
        steps.append("requested")
        if outcome == "heartbeat":
            # Let the real lease renewal observe the persisted flag during work.
            deadline = time.monotonic() + 7
            while time.monotonic() < deadline:
                time.sleep(0.1)
                emit({"step": "extract", "status": "thinking"})
            steps.append("kept working")
        if outcome == "retry":
            raise TimeoutError("provider timeout")
        if outcome == "failure":
            raise ValueError("invalid response")
        return {"jobs_found": 1}, {"step": "complete"}

    with (patch.object(run_manager, "get_supabase", return_value=db),
          patch.object(run_manager, "get_settings", return_value=cfg),
          patch.object(run_manager, "_run_workflow_dispatch", side_effect=dispatch)):
        run, _ = enqueue_or_get_run(user_id="owner", workflow_type="manual_job")
        claimed = run_manager.claim_next_run("worker")
        execute_claimed_run(claimed, "worker")

    row = db.runs[run["id"]]
    assert row["cancel_requested"] is True
    assert steps == ["requested"]
    assert row["status"] == "cancelled" and row["result"] == {}
    assert row["leased_until"] is None
    assert [e["event_type"] for e in db.events if e["event_type"] != "extract"] == ["cancelled"]


def test_idempotent_digest_email_is_scoped_to_user_and_day(rest_db):
    from app.graphs import daily_pipeline

    def deliver(user, day):
        state = {
            "user_profile": {"user_id": user, "email": f"{user}@example.com"},
            "analyzed_jobs": [{"id": "j1", "title": "AI Intern", "company": "Acme"}],
            "run_id": f"{user}-{day}", "idempotency_key": f"cron:{day}",
        }
        return daily_pipeline.send_digest_email_node(state, None)["email_status"]

    with (patch.object(daily_pipeline, "get_supabase", return_value=rest_db.client),
          patch.object(daily_pipeline, "get_effective_keys"),
          patch.object(daily_pipeline, "send_daily_digest_email",
                       side_effect=["error", "sent_resend", "sent_resend", "sent_resend"]) as send):
        with pytest.raises(ValueError, match="delivery failed"):
            deliver("anna", "2026-12-18")
        assert deliver("anna", "2026-12-18") == "sent_resend"
        assert deliver("anna", "2026-12-18") == "already_sent"
        assert deliver("ben", "2026-12-18") == "sent_resend"
        assert deliver("anna", "2026-12-19") == "sent_resend"
    assert [c.kwargs["idempotency_key"] for c in send.call_args_list] == [
        "digest/anna-2026-12-18", "digest/anna-2026-12-18",
        "digest/ben-2026-12-18", "digest/anna-2026-12-19",
    ]
    assert len(rest_db.rows["digest_logs"]) == 4


def test_job_answer_retry_preserves_reviewed_text(rest_db):
    from app.graphs import daily_pipeline

    question = "Describe your search project?"
    job = {"id": "job", "user_id": "owner", "url": "https://example.org/job", "match_score": 80}
    rest_db.rows["job_matches"].append(job)
    state = {"user_profile": {"user_id": "owner"}, "refresh_application_answers": True,
             "jobs_to_analyze": [{"url": job["url"], "jd_markdown": question, "source_ats": "other"}]}
    keys = SimpleNamespace(groq_api_key="fixture", groq_model="fixture", voyage_api_key="")
    analysis = daily_pipeline.JobAnalysisResult(
        company="Acme", title="Engineer", compensation="Unknown", match_score=80,
        missing_keywords=[], summary="Relevant", extracted_questions=[question], draft_answers=["Draft"],
    )
    with (patch.object(daily_pipeline, "get_supabase", return_value=rest_db.client),
          patch.object(daily_pipeline, "get_effective_keys", return_value=keys),
          patch.object(daily_pipeline, "_analyze_with_recovery", return_value=analysis)):
        daily_pipeline.daily_pipeline_graph.invoke({**state, "send_digest": False, "resume_step": "analyze_and_draft"})
        saved, = rest_db.rows["application_answers"]
        assert saved["user_id"] == "owner" and saved["job_match_id"] == "job"
        assert saved["question"] == question and saved["draft_answer"] == "Draft"
        saved["final_answer"] = "Human revision"
        state["jobs_to_analyze"][0]["jd_markdown"] += "\nWhy this team?"
        analysis.extracted_questions = ["DESCRIBE  your search project:*", "Why this team?"]
        analysis.draft_answers = ["Overwrite", "Second draft"]
        daily_pipeline.daily_pipeline_graph.invoke({**state, "send_digest": False, "resume_step": "analyze_and_draft"})
    assert len(rest_db.rows["application_answers"]) == 2
    assert saved["final_answer"] == "Human revision"
    assert rest_db.rows["application_answers"][1]["draft_answer"] == "Second draft"
    assert len([req for req in rest_db.requests if req.method == "POST"]) == 2


def test_github_vector_ids_are_stable_per_owner_and_repository():
    from app.graphs import github_kb_agent

    upserted_ids = []
    with patch.object(
        github_kb_agent,
        "get_effective_keys",
        return_value=SimpleNamespace(voyage_api_key="v", upstash_vector_rest_url="https://x.upstash.io", upstash_vector_rest_token="t"),
    ), patch.object(github_kb_agent, "is_vector_configured", return_value=True), patch.object(
        github_kb_agent, "embed_document", return_value=[0.1] * 512
    ), patch.object(
        github_kb_agent,
        "upsert_kb_vector",
        side_effect=lambda **kw: upserted_ids.append(kw["item_id"]),
    ):
        gh_state = {
            "user_id": "u-gh",
            "synthesized_items": [{"title": "Repo", "content": "Details", "full_name": "Org/Repo"}],
        }
        github_kb_agent.embed_and_store_kb(gh_state, None)
        github_kb_agent.embed_and_store_kb(gh_state, None)
        github_kb_agent.embed_and_store_kb({**gh_state, "user_id": "other"}, None)
        gh_state["synthesized_items"][0]["full_name"] = "Org/Other"
        github_kb_agent.embed_and_store_kb(gh_state, None)
    assert upserted_ids[0] == upserted_ids[1]
    assert len(set(upserted_ids)) == 3


def test_resume_upload_cleanup_after_database_failure():
    from app.graphs import resume_tailor
    from app.services.rendercv_builder import (
        StructuredEducation, StructuredProject, StructuredResumeData, StructuredSkillRow,
    )

    cv = StructuredResumeData(
        name="Alex",
        email="alex@example.com",
        education=[StructuredEducation(institution="MIT", area="CS", degree="B.S.", date="2024")],
        projects=[StructuredProject(name="Proj", highlights=["Did X"])],
        skills=[StructuredSkillRow(label="Languages", details="Python")],
    )
    tailor_state = {
        "user_id": "u-res",
        "job_match_id": "job-1",
        "run_id": str(uuid.uuid4()),
        "theme": "engineeringresumes",
        "job_match": {"company": "Acme", "title": "Intern"},
        "pdf_bytes": b"%PDF-1.4 mock",
        "typst_source": "// typst",
        "a4_fit": True,
        "grounded_score": "pass",
        "page_count": 1,
        "structured_cv": cv.model_dump(),
    }
    res_tbl = MagicMock()
    res_tbl.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data = []
    res_tbl.insert.return_value.execute.side_effect = RuntimeError("DB outage")
    sb_res = MagicMock()
    sb_res.table.return_value = res_tbl

    with patch.object(resume_tailor, "get_supabase", return_value=sb_res), patch.object(
        resume_tailor,
        "upload_resume_object",
        side_effect=["u-res/f.pdf", "u-res/f.typ"],
    ), patch.object(resume_tailor, "delete_resume_objects") as cleanup_mock:
        with pytest.raises(RuntimeError, match="DB outage"):
            resume_tailor.store_and_map_resume_node(tailor_state, None)
    cleanup_mock.assert_called_once_with("u-res", ["u-res/f.pdf", "u-res/f.typ"])


@pytest.mark.parametrize("boundary", [
    "classify_sources", "filter_jobs", "analyze_and_draft", "save_match", "publish_results", "send_digest_email", "complete",
])
def test_search_reclaims_after_crash_without_repeating_completed_calls(boundary):
    from app.graphs import daily_pipeline as pipeline
    from app.services.search_checkpoint import restore_checkpoint

    class WorkerStopped(BaseException):
        pass

    db = _InMemoryDurableDB()
    db.profiles = [{"user_id": "owner", "target_roles": ["Engineer"], "resume_text": "private resume"}]
    keys = SimpleNamespace(groq_api_key="test", tavily_api_key="test", apify_api_token="",
                           voyage_api_key="", groq_model="test")
    urls = ["https://example.org/jobs/1", "https://example.org/jobs/2"]
    plan = pipeline.SearchPlanResult(candidate_summary="Engineer", search_queries=["Engineer"], social_queries=[])
    decisions = [
        pipeline.JobFilterResult(company_name=name, role_title="Engineer", company_verified=True,
            is_good_company=True, company_tier="Startup", is_open=True, location="Remote",
            posting_year="Not listed", experience_matches=True, priority_rank=9, keep=True, reason="Fit")
        for name in ("A", "B")
    ]
    analyses = [
        pipeline.JobAnalysisResult(company=name, title="Engineer", match_score=score,
            compensation="Compensation not mentioned", missing_keywords=[], summary="Fit")
        for name, score in [("A", 85), ("B", 95)]
    ]
    write = run_manager._update_attempt

    def interrupt(run, values):
        write(run, values)
        if not values.get("result", {}).get("_search_checkpoint"):
            return
        restored = restore_checkpoint(db.runs[run["id"]], {})
        if restored["resume_step"] != boundary:
            return
        if boundary == "filter_jobs" and not restored.get("verified"):
            return
        if boundary == "analyze_and_draft" and not restored.get("analyzed_jobs"):
            return
        raise WorkerStopped

    with (patch.object(run_manager, "get_supabase", return_value=db),
          patch("app.services.user_keys.get_effective_keys", return_value=keys),
          patch.object(pipeline, "get_supabase") as storage,
          patch.object(pipeline, "TavilyClient") as tavily,
          patch.object(pipeline, "ChatGroq"),
          patch.object(pipeline, "_invoke_json_model", side_effect=[plan, *decisions]) as model,
          patch.object(pipeline, "_analyze_with_recovery", side_effect=analyses) as analyze,
          patch.object(pipeline, "send_daily_digest_email", return_value="sent_resend") as email):
        table = storage.return_value.table.return_value
        query = table.select.return_value.eq.return_value
        query.execute.return_value.data = [{"url": "https://example.org/old", "company": "Old", "title": "Role"}]
        query.eq.return_value.limit.return_value.execute.return_value.data = []
        query.eq.return_value.like.return_value.limit.return_value.execute.return_value.data = []
        table.insert.return_value.execute.side_effect = [
            SimpleNamespace(data=[{"id": name, "url": url, "company": name, "title": "Engineer",
                                   "match_score": score}])
            for name, url, score in zip(("A", "B"), urls, (85, 95))
        ] + [SimpleNamespace(data=[])]
        tavily.return_value.search.return_value = {"results": [{"url": url, "title": "Engineer"} for url in urls]}
        tavily.return_value.extract.return_value = {"results": [
            {"url": url, "raw_content": "Engineering role " * 20} for url in urls
        ]}
        run, _ = enqueue_or_get_run(user_id="owner", workflow_type="daily_pipeline")
        first = run_manager.claim_next_run("first")
        with patch.object(run_manager, "_update_attempt", side_effect=interrupt), pytest.raises(WorkerStopped):
            execute_claimed_run(first, "first")
        row = db.runs[run["id"]]
        assert "_search_checkpoint" in row["result"]
        expected = {}
        if boundary in ("send_digest_email", "complete"):
            expected = {"jobs_found": 2, "job_ids": ["B", "A"],
                        "email_status": "pending" if boundary == "send_digest_email" else "sent_resend"}
        assert run_manager.get_run(run["id"], "owner")["result"] == expected
        assert run_manager.list_user_runs("owner")[0]["result"] == expected
        with pytest.raises(ValueError, match="restore"):
            restore_checkpoint({**row, "user_id": "other"}, {})
        row["leased_until"] = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
        replacement = run_manager.claim_next_run("replacement")
        with pytest.raises(run_manager.LeaseLost):
            run_manager._mark_run_succeeded(first, {}, {})
        execute_claimed_run(replacement, "replacement")
        assert row["status"] == "succeeded", row["error"]
        assert row["result"] == {"jobs_found": 2, "job_ids": ["B", "A"], "email_status": "sent_resend"}
        assert model.call_count == 3
        assert tavily.return_value.search.call_count == 5
        assert tavily.return_value.extract.call_count == 1
        assert analyze.call_count == 2
        assert email.call_count == 1
        assert email.call_args.kwargs["idempotency_key"] == f"digest/{run['id']}"
        assert any(event["event_type"] == "recovery" for event in db.events)


def test_continue_after_limit_reuses_approved_search_and_only_scores_unfinished_postings():
    from app.graphs import copilot, daily_pipeline as pipeline
    from app.services.search_checkpoint import encode_checkpoint

    db = _InMemoryDurableDB()
    db.profiles = [{"user_id": "owner", "target_roles": ["Engineer"]}]
    urls = ["https://example.org/first", "https://example.org/second"]
    state = {"user_profile": db.profiles[0], "saved_roles": [],
             "jobs_to_analyze": [{"url": url, "jd_markdown": "Engineer", "source_ats": "other"} for url in urls]}
    keys = SimpleNamespace(groq_api_key="test", groq_model="test", voyage_api_key="")
    analyses = [pipeline.JobAnalysisResult(company=name, title="Engineer", match_score=score,
                compensation="Unknown", missing_keywords=[], summary="Fit") for name, score in [("A", 85), ("B", 95)]]

    with (patch.object(run_manager, "get_supabase", return_value=db),
          patch("app.services.user_keys.get_effective_keys", return_value=keys),
          patch.object(pipeline, "get_supabase") as storage,
          patch.object(pipeline, "TavilyClient") as tavily,
          patch.object(pipeline, "_analyze_with_recovery", side_effect=[
              analyses[0], pipeline.ProviderUnavailable("Groq rate limit"), analyses[1],
          ]) as analyze):
        table = storage.return_value.table.return_value
        table.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data = []
        table.insert.return_value.execute.side_effect = [
            SimpleNamespace(data=[{"id": name, "url": url, "company": name, "title": "Engineer", "match_score": score}])
            for name, url, score in zip(("A", "B"), urls, (85, 95))
        ]
        run, _ = enqueue_or_get_run(user_id="owner", workflow_type="daily_pipeline",
                                    idempotency_key="search-plan:plan", max_attempts=1,
                                    payload={"send_digest": False})
        row = db.runs[run["id"]]
        row["result"] = encode_checkpoint(row, "analyze_and_draft", state)
        execute_claimed_run(run_manager.claim_next_run("first"), "first")
        assert row["status"] == "failed"
        assert run_manager.public_run(row)["can_resume"]
        assert run_manager.public_run(row)["result"] == {}
        assert run_manager.resume_chat_search("another", "plan", run["id"], 1) == "unavailable"
        assert run_manager.resume_chat_search("owner", "other", run["id"], 1) == "unavailable"
        assert run_manager.resume_chat_search("owner", "plan", run["id"], 0) == "changed"
        assert row["status"] == "failed"

        chat = MagicMock()
        plans = MagicMock()
        for method in ("select", "eq", "limit"):
            getattr(plans, method).return_value = plans
        plans.execute.return_value.data = [{"status": "applied", "payload": {"run_id": run["id"]}}]
        messages = MagicMock()
        for method in ("select", "eq", "order", "limit"):
            getattr(messages, method).return_value = messages
        messages.execute.return_value.data = [
            {"role": "assistant", "proposal_id": "plan", "content": "No listings have been searched yet."}
        ]
        chat.table.side_effect = {"copilot_proposals": plans, "workflow_runs": db.table("workflow_runs"),
                                  "copilot_messages": messages}.__getitem__
        with (patch.object(copilot, "get_supabase", return_value=chat),
              patch.object(copilot, "classify_request", side_effect=AssertionError("unexpected routing call"))):
            events = list(copilot.copilot_graph.stream(
                {"user_id": "owner", "conversation_id": "thread", "message": "continue"}, stream_mode="custom"
            ))
        plans.eq.assert_any_call("conversation_id", "thread")
        assert "failed" in messages.execute.return_value.data[0]["content"]
        assert any(e.get("run_id") == run["id"] and e["type"] == "run.linked" for e in events)
        assert any(e["type"] == "token" for e in events)
        assert row["status"] == "queued"
        assert run_manager.resume_chat_search("owner", "plan", run["id"], 1) == "queued"
        execute_claimed_run(run_manager.claim_next_run("second"), "second")
        assert row["status"] == "succeeded", row["error"]
        assert row["result"]["job_ids"] == ["B", "A"]
        assert analyze.call_count == 3
        assert len(db.runs) == 1
        tavily.assert_not_called()


def test_no_restart_when_failed_search_has_no_checkpoint():
    db = _InMemoryDurableDB()
    with patch.object(run_manager, "get_supabase", return_value=db):
        run, _ = enqueue_or_get_run(user_id="owner", workflow_type="daily_pipeline",
                                    idempotency_key="search-plan:plan")
        db.runs[run["id"]]["status"] = "failed"
        assert run_manager.resume_chat_search("owner", "plan", run["id"], 0) == "unavailable"
        assert db.runs[run["id"]]["status"] == "failed"


def test_deferred_worker_releases_slot_and_keeps_checkpoint():
    from app.services.llm_throttle import CapacityWait

    db = _InMemoryDurableDB()
    with patch.object(run_manager, "get_supabase", return_value=db):
        task, _ = enqueue_or_get_run(user_id="owner", workflow_type="daily_pipeline")
        row = db.runs[task["id"]]
        row["result"] = {"_search_checkpoint": "private"}
        attempt = run_manager.claim_next_run("worker")
        run_manager._mark_run_failed_or_retry(attempt, CapacityWait(42))
        assert row["status"] == "queued" and not row["lease_owner"]
        assert row["result"] == {"_search_checkpoint": "private"}
        assert run_manager.claim_next_run("worker") is None
        other, _ = enqueue_or_get_run(user_id="other", workflow_type="manual_job")
        assert run_manager.claim_next_run("worker")["id"] == other["id"]
        row["leased_until"] = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
        assert run_manager.claim_next_run("worker")["id"] == row["id"]


def test_retry_save_reuses_prepared_score_after_write_failure():
    from app.graphs import daily_pipeline as pipeline
    from app.services.search_checkpoint import encode_checkpoint

    db = _InMemoryDurableDB()
    db.profiles = [{"user_id": "owner"}]
    job = {"url": "https://example.org/job/1", "jd_markdown": "private job description", "source_ats": "other"}
    state = {"user_profile": db.profiles[0], "jobs_to_analyze": [job],
             "screened_jobs": [{"url": job["url"], "verdict": "open"}]}
    analysis = pipeline.JobAnalysisResult(company="Example", title="Engineer", match_score=90,
                                          compensation="Unknown", missing_keywords=[], summary="Fit")
    keys = SimpleNamespace(groq_api_key="fixture", groq_model="fixture", voyage_api_key="")
    with (patch.object(run_manager, "get_supabase", return_value=db),
          patch("app.services.user_keys.get_effective_keys", return_value=keys),
          patch.object(pipeline, "_analyze_with_recovery", return_value=analysis) as score,
          patch.object(pipeline, "get_supabase") as storage):
        table = storage.return_value.table.return_value
        table.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data = []
        table.insert.return_value.execute.side_effect = [
            ConnectionError("database offline"),
            SimpleNamespace(data=[{**job, "id": "saved", "company": "Example", "title": "Engineer", "match_score": 90}]),
        ]
        task, _ = enqueue_or_get_run(user_id="owner", workflow_type="daily_pipeline",
                                     payload={"send_digest": False}, idempotency_key="search-plan:plan")
        row = db.runs[task["id"]]
        row["result"] = encode_checkpoint(row, "analyze_and_draft", state)
        execute_claimed_run(run_manager.claim_next_run("one"), "one")
        public = run_manager.public_run(row)["result"]
        assert public["screened_jobs"][0]["scoring"] == "failed"
        assert "private job description" not in str(public)
        assert run_manager.retry_scoring("owner", task["id"], "failed", 1)
        execute_claimed_run(run_manager.claim_next_run("two"), "two")
        assert row["result"]["job_ids"] == ["saved"]
        assert table.insert.call_count == 2
        first, retry = table.insert.call_args_list
        assert first == retry
        score.assert_called_once()


@pytest.mark.parametrize("delivery", ["error", "sent_resend"])
def test_scheduled_matches_survive_delivery_failure_and_followup_never_resends(delivery):
    from app.graphs import daily_pipeline as pipeline
    from app.services.search_checkpoint import encode_checkpoint

    db = _InMemoryDurableDB()
    db.profiles = [{"user_id": "owner"}]
    state = {"user_profile": db.profiles[0], "analyzed_jobs": [{"id": "first", "match_score": 90}],
             "scoring_backlog": [{"url": "https://example.org/job/2", "scoring": "deferred"}]}
    with (patch.object(run_manager, "get_supabase", return_value=db),
          patch.object(pipeline, "get_supabase") as storage,
          patch("app.services.user_keys.get_effective_keys"),
          patch.object(pipeline, "send_daily_digest_email", return_value=delivery) as email,
          patch.object(pipeline, "_prepare_match", return_value={"posting": {}, "answers": []}),
          patch.object(pipeline, "_persist_match", return_value={"id": "second", "match_score": 70})):
        query = storage.return_value.table.return_value.select.return_value.eq.return_value
        query.eq.return_value.like.return_value.limit.return_value.execute.return_value.data = []
        task, _ = enqueue_or_get_run(user_id="owner", workflow_type="daily_pipeline")
        row = db.runs[task["id"]]
        row["result"] = encode_checkpoint(row, "publish_results", state)
        execute_claimed_run(run_manager.claim_next_run("one"), "one")
        assert row["result"]["job_ids"] == ["first"]
        if delivery == "error":
            assert row["status"] == "failed"
            assert row["result"] == {"jobs_found": 1, "job_ids": ["first"], "email_status": "error"}
        else:
            assert run_manager.retry_scoring("owner", row["id"], "deferred", 1)
            execute_claimed_run(run_manager.claim_next_run("two"), "two")
            assert row["result"] == {"jobs_found": 2, "job_ids": ["first", "second"], "email_status": delivery}
        email.assert_called_once()


def test_partial_search_recovers_only_selected_batch_without_another_search():
    from app.graphs import daily_pipeline as pipeline
    from app.services.search_checkpoint import encode_checkpoint

    db = _InMemoryDurableDB()
    db.profiles = [{"user_id": "owner", "target_roles": ["Engineer"]}]
    jobs = [{"url": f"https://example.org/jobs/{n}", "jd_markdown": f"Description {n}",
             "source_ats": "other"} for n in range(7)]
    state = {"user_profile": db.profiles[0], "jobs_to_analyze": jobs[:5],
             "scoring_backlog": [{**job, "scoring": "deferred"} for job in jobs[5:]],
             "screened_jobs": [{"url": j["url"], "verdict": "open"} for j in jobs]}
    keys = SimpleNamespace(groq_api_key="fixture", groq_model="fixture", voyage_api_key="")
    visited = []
    def score(_key, _model, messages, *_args):
        index = next(i for i in range(7) if f"Description {i}" in messages[1].content)
        visited.append(index)
        if index == 3 and visited.count(index) == 1:
            raise pipeline.CapacityWait(30)
        if 1 <= index <= 4 and visited.count(index) == (2 if index == 3 else 1):
            raise pipeline.JobAnalysisUnavailable("test")
        return pipeline.JobAnalysisResult(company="Example", title="Engineer", match_score=80,
                                          compensation="Unknown", missing_keywords=[], summary="Fit")

    with (patch.object(run_manager, "get_supabase", return_value=db),
          patch("app.services.user_keys.get_effective_keys", return_value=keys),
          patch.object(pipeline, "get_supabase") as storage,
          patch.object(pipeline, "TavilyClient") as tavily,
          patch.object(pipeline, "_analyze_with_recovery", side_effect=score)):
        table = storage.return_value.table.return_value
        table.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data = []
        table.insert.side_effect = lambda data: MagicMock(execute=lambda: SimpleNamespace(data=[{**data, "id": data["url"][-1]}]))
        task, _ = enqueue_or_get_run(user_id="owner", workflow_type="daily_pipeline",
                                     idempotency_key="search-plan:plan", payload={"send_digest": False})
        row = db.runs[task["id"]]
        row["result"] = encode_checkpoint(row, "analyze_and_draft", state)
        execute_claimed_run(run_manager.claim_next_run("one"), "one")
        assert visited == [0, 1, 2, 3] and row["status"] == "queued"
        row["leased_until"] = (datetime.now(timezone.utc) - timedelta(seconds=1)).isoformat()
        execute_claimed_run(run_manager.claim_next_run("resume"), "resume")
        assert visited == [0, 1, 2, 3, 3, 4]
        public = run_manager.public_run(row)["result"]
        assert public["job_ids"] == ["0"]
        assert public["scoring_counts"] == {"failed": 4, "deferred": 2}
        assert "_scoring_checkpoint" not in public and "Description" not in str(public)
        assert not run_manager.retry_scoring("other", task["id"], "failed", 2)
        assert run_manager.retry_scoring("owner", task["id"], "failed", 2)
        assert not run_manager.retry_scoring("owner", task["id"], "failed", 2)
        execute_claimed_run(run_manager.claim_next_run("two"), "two")
        assert visited == [0, 1, 2, 3, 3, 4, 1, 2, 3, 4]
        assert row["result"]["scoring_counts"] == {"failed": 0, "deferred": 2}
        assert run_manager.retry_scoring("owner", task["id"], "deferred", 3)
        execute_claimed_run(run_manager.claim_next_run("three"), "three")
        assert visited[-2:] == [5, 6]
        assert sorted(row["result"]["job_ids"]) == list("0123456")
        assert "_scoring_checkpoint" not in row["result"]
        tavily.assert_not_called()


def test_transient_digest_failure_retries_only_delivery():
    import httpx
    from app.graphs import daily_pipeline as pipeline
    from app.services.search_checkpoint import encode_checkpoint

    db = _InMemoryDurableDB()
    profile = {"user_id": "owner", "email": "owner@example.org"}
    db.profiles = [profile]
    with (patch.object(run_manager, "get_supabase", return_value=db),
          patch.object(pipeline, "get_supabase") as storage,
          patch("app.services.user_keys.get_effective_keys"),
          patch.object(pipeline, "TavilyClient") as tavily,
          patch.object(pipeline, "_analyze_with_recovery") as score,
          patch.object(pipeline, "send_daily_digest_email",
                       side_effect=[httpx.ReadTimeout("timeout"), "sent_resend"]) as send):
        lookup = storage.return_value.table.return_value.select.return_value.eq.return_value.eq.return_value
        lookup.like.return_value.limit.return_value.execute.return_value.data = []
        run, _ = enqueue_or_get_run(user_id="owner", workflow_type="daily_pipeline", max_attempts=2)
        row = db.runs[run["id"]]
        row["result"] = encode_checkpoint(row, "send_digest_email", {
            "user_profile": profile, "analyzed_jobs": [{"id": "one", "title": "Engineer"}],
        })
        execute_claimed_run(run_manager.claim_next_run("first"), "first")
        assert row["status"] == "queued" and "_search_checkpoint" in row["result"]
        execute_claimed_run(run_manager.claim_next_run("second"), "second")
        assert row["status"] == "succeeded" and row["result"]["email_status"] == "sent_resend"
        assert [call.kwargs["idempotency_key"] for call in send.call_args_list] == ["digest/" + row["id"]] * 2
        tavily.assert_not_called()
        score.assert_not_called()


def test_replay_skips_failed_attempt_across_event_pages():
    rows = [{"id": n, "payload": {"step": "analyze"}} for n in range(1, 52)]
    rows[49]["payload"] = {"step": "error", "status": "error"}
    rows[50]["payload"] = {"step": "complete", "status": "done"}

    async def collect():
        return [json.loads(frame.split("data: ")[1]) async for frame in run_manager.subscribe_run_sse("run", "owner")]

    def events(run_id, user_id, cursor, limit):
        return [row for row in rows if row["id"] > cursor][:limit]

    with patch.object(run_manager, "list_run_events", side_effect=events), patch.object(
        run_manager, "get_run", return_value={"status": "succeeded", "result": {"job": {"id": "saved"}}}
    ):
        frames = asyncio.run(collect())
    assert [frame["step"] for frame in frames] == ["analyze"] * 49 + ["complete"]
    assert frames[-1]["job"]["id"] == "saved"


def test_changed_description_cannot_reuse_idempotency_key():
    with patch.object(run_manager, "get_supabase", return_value=_InMemoryDurableDB()):
        kwargs = dict(user_id="owner", workflow_type="manual_job", idempotency_key="same")
        enqueue_or_get_run(**kwargs, payload={"jd_text": "original"})
        with pytest.raises(run_manager.RunInputConflict):
            enqueue_or_get_run(**kwargs, payload={"jd_text": "revised"})
