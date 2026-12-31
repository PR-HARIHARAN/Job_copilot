from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

import httpx
from fastapi.testclient import TestClient

from app import main


def test_answer_cursor_keeps_every_owned_answer_and_excludes_other_users(rest_db, monkeypatch):
    monkeypatch.setattr(main, "get_supabase", lambda: rest_db.client)
    job = str(uuid4())
    db = rest_db.client
    ids = sorted(str(uuid4()) for _ in range(105))
    for index, answer_id in enumerate(reversed(ids)):
        db.table("application_answers").insert({
            "user_id": "other" if answer_id == ids[2] else "owner", "id": answer_id,
            "job_match_id": job, "question": str(index),
        }).execute()
    first = main._answer_page("owner", job)
    assert len(first["answers"]) == 100
    second = main._answer_page("owner", job, first["next_answer_id"])
    assert second["next_answer_id"] is None
    assert [r["id"] for r in first["answers"] + second["answers"]] == ids[:2] + ids[3:]


def test_resume_metadata_and_single_owner_scoped_pdf():
    rid = uuid4()
    q = MagicMock()
    for method in ("select", "eq", "limit", "range", "order"):
        getattr(q, method).return_value = q
    q.execute.side_effect = [
        SimpleNamespace(data=[{"id": str(rid), "pdf_storage_path": "owner/cv.pdf"}]),
        SimpleNamespace(data=[]),
        SimpleNamespace(data=[{"pdf_storage_path": "owner/cv.pdf"}]),
    ]
    with patch.object(main, "get_supabase") as db, patch.object(
        main, "create_resume_signed_url", return_value="https://example.org/pdf"
    ) as sign, patch.dict(main.app.dependency_overrides, {main.get_current_user_id: lambda: "owner"}):
        db.return_value.table.return_value = q
        client = TestClient(main.app)
        assert client.get("/api/resumes").json()["resumes"] == [{"id": str(rid), "has_pdf": True}]
        assert "latex_content" not in q.select.call_args.args[0]
        assert client.get(f"/api/resumes/{rid}/pdf").status_code == 404
        sign.assert_not_called()
        response = client.get(f"/api/resumes/{rid}/pdf?download=true")
        assert response.json() == {"url": "https://example.org/pdf"}
        assert "no-store" in response.headers["cache-control"]
        q.eq.assert_any_call("id", str(rid))
        q.eq.assert_any_call("user_id", "owner")
        sign.assert_called_once_with("owner", "owner/cv.pdf", 300, download=True)


def test_progress_uses_one_scoped_request_and_redacts_checkpoint():
    run_id = str(uuid4())
    def progress(request):
        import json
        assert json.loads(request.content) == {
            "p_owner": "owner", "p_run": run_id, "p_after": 4, "p_limit": 200,
        }
        return httpx.Response(200, json={"run": {"id": run_id, "result": {"_search_checkpoint": "private"}},
                                         "events": [{"id": 5}]})

    cfg = SimpleNamespace(WORKER_MODE="disabled", SUPABASE_URL="https://example.org", SUPABASE_SERVICE_ROLE_KEY="fixture")
    with patch.dict(main.app.dependency_overrides, {main.get_current_user_id: lambda: "owner"}), \
            patch.object(main, "get_settings", return_value=cfg), TestClient(main.app) as client:
        pool = main.app.state.progress_http
        with patch.object(pool, "_transport", httpx.MockTransport(progress)), patch.object(pool, "_mounts", {}):
            response = client.get(f"/api/runs/{run_id}/events?after_id=4&limit=999")
            assert response.json()["events"] == [{"id": 5}]
            assert "private" not in response.text
    assert pool.is_closed and main.app.state.groq_http.is_closed
