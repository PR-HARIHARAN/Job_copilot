import asyncio
import json
import threading
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException

from app import main
from app.graphs import resume_tailor
from app.services import run_manager


def query(rows):
    q = MagicMock()
    for method in ("select", "eq", "is_", "limit", "order", "range", "single"):
        getattr(q, method).return_value = q
    q.execute.return_value.data = rows
    return q


def test_reconnect_and_upload_do_not_run_db_on_event_loop():
    async def request():
        loop_thread = threading.get_ident()
        def lookup(*args):
            assert threading.get_ident() != loop_thread
            return None

        def create(owner, version, action, data):
            assert threading.get_ident() != loop_thread
            assert (owner, action, data["extracted_text"]) == ("owner", "create", "new text")
            return {"id": version}

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://test") as client:
            with patch.object(main, "get_run", side_effect=lookup), patch.object(
                main, "_change_resume", side_effect=create
            ), patch.object(main, "enforce_user_rate_limit"):
                assert (await client.get(f"/api/runs/{uuid4()}/stream")).status_code == 404
                assert (await client.post("/api/resumes", data={"extracted_text": "new text"})).status_code == 200

    with patch.dict(main.app.dependency_overrides, {main.get_current_user_id: lambda: "owner"}):
        asyncio.run(request())


def test_master_selection_never_prefers_older_structured_version():
    current = {"id": "new", "is_active": True, "extracted_text": "latest", "latex_content": ""}
    older = {"id": "old", "is_active": False, "latex_content": "previous"}
    q = query([current, older])
    with patch.object(resume_tailor, "get_supabase") as db, patch.object(
        resume_tailor, "parse_master_cv", return_value=None
    ) as parse:
        db.return_value.table.return_value = q
        data, _, row, text = resume_tailor.load_master_resume_record("owner")
    assert data is None and row == current and text == "latest"
    parse.assert_called_once_with("")
    q.is_.assert_called_once_with("job_match_id", "null")
    q.limit.assert_called_once_with(1)


def test_job_detail_includes_fit_and_scopes_resume_to_job_and_owner():
    rid = uuid4()
    tables = {name: query([]) for name in ("application_answers", "chat_messages", "application_packets")}
    tables["resumes"] = query([{"id": str(rid)}])
    tables["job_matches"] = query({"id": "job", "url": "https://example.org/job", "why_match": "Python"})
    with patch.object(main, "get_supabase") as db:
        db.return_value.table.side_effect = tables.__getitem__
        result = asyncio.run(main.get_job_detail("job", user_id="owner", resume_id=rid))
    assert "why_match" in tables["job_matches"].select.call_args.args[0].split(", ")
    assert result["job"]["why_match"] == "Python"
    assert result["mapped_resume"]["id"] == str(rid)
    for column, value in (("user_id", "owner"), ("job_match_id", "job"), ("id", str(rid))):
        tables["resumes"].eq.assert_any_call(column, value)


def test_old_completion_cannot_replace_current_result_when_final_event_missing():
    stale = {"id": 10, "payload": {"attempt": 1, "step": "complete", "job_id": "stale"}}
    run = {"attempt_count": 2, "status": "succeeded", "result": {"job_id": "current"}}

    async def replay():
        return [json.loads(frame.split("data: ")[1]) async for frame in run_manager.subscribe_run_sse("r", "u")]

    with patch.object(run_manager, "get_run", return_value=run), patch.object(
        run_manager, "list_run_events", side_effect=lambda r, u, cursor, limit: [] if cursor else [stale]
    ):
        event, = asyncio.run(replay())
    assert event["job_id"] == "current" and event["attempt"] == 2


def test_sync_isolates_failures_retries_transient_writes_and_skips_existing():
    rows = [{"id": item, "title": item, "content": "example"} for item in ("known", "bad", "good")]
    keys = SimpleNamespace(upstash_vector_rest_url="url", upstash_vector_rest_token="token", voyage_api_key="key")
    with (patch.object(main, "get_effective_keys", return_value=keys),
          patch.object(main, "enforce_user_rate_limit"),
          patch.object(main, "get_supabase") as db,
          patch.object(main, "list_kb_vectors", return_value=[rows[0]]),
          patch.object(main, "embed_document", side_effect=[ValueError("private"), [0.5]]) as embed,
          patch.object(main, "upsert_kb_vector", side_effect=[httpx.ReadTimeout("timeout"), None]) as write,
          patch.object(main.time, "sleep") as wait):
        db.return_value.table.return_value = query(rows)
        response = main.sync_kb_embeddings(None, "owner")
        assert response.status_code == 207
        result = json.loads(response.body)
        assert [item["status"] for item in result["items"]] == ["skipped", "failed", "synced"]
        assert result["synced"] == result["failed"] == result["skipped"] == 1
        assert b"private" not in response.body
        assert embed.call_count == write.call_count == 2
        wait.assert_called_once_with(0.5)
        db.return_value.table.side_effect = RuntimeError("offline")
        with pytest.raises(HTTPException) as failure:
            main.sync_kb_embeddings(None, "owner")
        assert failure.value.status_code == 503
