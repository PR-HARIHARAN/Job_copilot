from collections import Counter
from pathlib import Path
import re
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from app.db import get_current_user_id
from app.main import app
from app.services.maintenance import reconcile_user_orphans

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR / "scripts") not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR / "scripts"))


def test_fastapi_route_uniqueness():
    pairs: list[tuple[str, str]] = []
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        for method in sorted(route.methods or ()):
            if method in ("HEAD", "OPTIONS"):
                continue
            pairs.append((method, route.path))

    counts = Counter(pairs)
    duplicates = {pair: cnt for pair, cnt in counts.items() if cnt > 1}
    assert not duplicates, f"Duplicate FastAPI routes detected: {duplicates}"


def test_ordered_migration_manifest_and_repeatable_guards():
    import verify_migrations

    ordered = verify_migrations.load_ordered_migrations()
    versions = [m["version"] for m in ordered]
    assert versions == [f"{i:04d}" for i in range(1, 19)]

    # Match each incremental CREATE to its own earlier DROP on the same table.
    policy = re.compile(
        r'^\s*(create\s+policy|drop\s+policy\s+if\s+exists)\s+'
        r'("[^"]+"|\w+)\s+on\s+([\w.]+)', re.I | re.M,
    )
    for entry in ordered[1:]:
        sql = entry["sql"]
        guards = set()
        creates = 0
        for action, name, table in policy.findall(sql):
            key = (table.lower(), name if name.startswith('"') else name.lower())
            if action.lower().startswith("create"):
                assert key in guards, f"{entry['file']} missing DROP POLICY IF EXISTS for {key}"
                guards.remove(key)
                creates += 1
            else:
                guards.add(key)
        assert creates == len(re.findall(r"^\s*create\s+policy\b", sql, re.I | re.M)), entry["file"]


def test_paginated_selective_reads_for_jobs_resumes_and_conversations():
    client = TestClient(app)

    jobs_q = MagicMock()
    for m in ("select", "eq", "in_", "order", "range", "gte"):
        getattr(jobs_q, m).return_value = jobs_q
    jobs_q.execute.return_value.data = [{"id": "j1"}, {"id": "j2"}]

    resumes_q = MagicMock()
    for m in ("select", "eq", "order", "range"):
        getattr(resumes_q, m).return_value = resumes_q
    resumes_q.execute.return_value.data = [{"id": "r1", "pdf_storage_path": None}]

    conv_q = MagicMock()
    for m in ("select", "eq", "order", "range"):
        getattr(conv_q, m).return_value = conv_q
    conv_q.execute.return_value.data = [{"id": "c1"}]

    tables = {"job_matches": jobs_q, "resumes": resumes_q, "copilot_conversations": conv_q}
    db = MagicMock()
    db.table.side_effect = tables.__getitem__

    app.dependency_overrides[get_current_user_id] = lambda: "u-page"
    try:
        with patch("app.main.get_supabase", return_value=db):
            res_jobs = client.get("/api/jobs?limit=2&offset=4")
            assert res_jobs.status_code == 200
            body_jobs = res_jobs.json()
            assert body_jobs["limit"] == 2
            assert body_jobs["offset"] == 4
            assert body_jobs["has_more"] is True
            selected_cols = jobs_q.select.call_args.args[0]
            assert "jd_markdown" not in selected_cols
            jobs_q.range.assert_called_with(4, 5)

            assert client.get("/api/jobs?compact=true").status_code == 200
            compact = set(jobs_q.select.call_args.args[0].replace(" ", "").split(","))
            assert compact == {"id", "url", "company", "title", "compensation", "match_score",
                               "status", "created_at", "discovery_source_url"}
            jobs_q.order.assert_called_with("id", desc=True)

            res_jobs_jd = client.get("/api/jobs?include_jd=true")
            assert res_jobs_jd.status_code == 200
            assert "jd_markdown" in jobs_q.select.call_args.args[0]

            job_id = "52f20f21-b422-4c1a-9e24-7a56378d3d55"
            jobs_q.execute.side_effect = [
                APIError({"code": "42703", "message": "column job_matches.discovery_source_url does not exist"}),
                SimpleNamespace(data=[{"id": job_id, "company": "Acme"}]),
            ]
            run_jobs = client.get("/api/jobs", params={"job_ids": job_id, "include_jd": "true"})
            assert run_jobs.status_code == 200
            assert run_jobs.json()["jobs"] == [{"id": job_id, "company": "Acme"}]
            jobs_q.eq.assert_called_with("user_id", "u-page")
            jobs_q.in_.assert_called_with("id", [job_id])
            assert "discovery_source_url" not in jobs_q.select.call_args.args[0]
            assert client.get("/api/jobs?job_ids=invalid").status_code == 422

            res_resumes = client.get("/api/resumes?limit=10&offset=0")
            assert res_resumes.status_code == 200
            assert res_resumes.json()["has_more"] is False
            resumes_q.range.assert_called_with(0, 9)

            res_conv = client.get("/api/copilot/conversations?limit=5&offset=5")
            assert res_conv.status_code == 200
            assert res_conv.json()["offset"] == 5
            conv_q.range.assert_called_with(5, 9)
    finally:
        app.dependency_overrides.clear()


def test_orphan_reconciliation_sweeps_unreferenced_storage_and_stale_vectors():
    client = TestClient(app)
    assert client.post("/api/cron/reconcile").status_code == 401

    res_q = MagicMock()
    for m in ("select", "eq", "limit"):
        getattr(res_q, m).return_value = res_q
    res_q.execute.return_value.data = [
        {"pdf_storage_path": "u1/kept.pdf", "tex_storage_path": "u1/kept.typ"}
    ]
    runs_q = MagicMock()
    for m in ("select", "eq", "in_", "lt", "limit", "delete"):
        getattr(runs_q, m).return_value = runs_q
    runs_q.execute.return_value.data = []

    db = MagicMock()
    db.table.side_effect = lambda name: res_q if name == "resumes" else runs_q

    keys = SimpleNamespace(
        upstash_vector_rest_url="https://vec.upstash.io",
        upstash_vector_rest_token="tok",
    )
    vectors = [
        {"id": "vec-ok", "title": "Valid Project", "content": "Built X"},
        {"id": "vec-stale", "title": "", "content": ""},
    ]

    with patch("app.services.maintenance.get_supabase", return_value=db), patch(
        "app.services.maintenance.list_user_resume_objects",
        return_value=["u1/kept.pdf", "u1/orphan.pdf"],
    ), patch("app.services.maintenance.delete_resume_objects") as del_storage, patch(
        "app.services.maintenance.get_effective_keys", return_value=keys
    ), patch("app.services.maintenance.is_vector_configured", return_value=True), patch(
        "app.services.maintenance.list_kb_vectors", return_value=vectors
    ), patch("app.services.maintenance.delete_kb_vectors") as del_vecs:
        dry = reconcile_user_orphans("u1", max_items=50, dry_run=True)
        assert dry["orphaned_storage_found"] == 1
        assert dry["storage_deleted"] == 0
        assert dry["stale_vectors_found"] == 1
        assert dry["vectors_deleted"] == 0
        del_storage.assert_not_called()
        del_vecs.assert_not_called()

        live = reconcile_user_orphans("u1", max_items=50, dry_run=False)
        assert live["storage_deleted"] == 1
        assert live["vectors_deleted"] == 1
        del_storage.assert_called_once_with("u1", ["u1/orphan.pdf"])
        del_vecs.assert_called_once_with("https://vec.upstash.io", "tok", "u1", ["vec-stale"])
