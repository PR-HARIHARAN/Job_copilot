import asyncio
from contextlib import asynccontextmanager
import hashlib
import io
import json
import logging
import os
import re
import secrets
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal
from urllib.parse import urlencode, urlparse

import httpx
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, Response, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from postgrest.exceptions import APIError
from pydantic import BaseModel, Field

from app.config import get_settings
from app.db import get_current_user_id, get_supabase
from app.graphs.github_kb_agent import GitHubCredentialsError, list_github_repos
from app.graphs.job_chat import stream_job_chat
from app.graphs.copilot import ensure_default_conversation, stream_copilot
from app.graphs.resume_tailor import (
    generate_resume_suggestions,
    load_master_resume_record,
    parse_resume_to_master_data,
    retrieve_kb_projects_tool,
    suggest_kb_resume_advice,
)
from app.services.rendercv_builder import (
    StructuredResumeData,
    VALID_THEMES,
    compile_rendercv_pdf,
    serialize_master_cv,
    structured_cv_to_text,
)
from app.services.embeddings import embed_document, invalidate_embedding_cache
from app.services.maintenance import reconcile_orphans_batch, reconcile_user_orphans
from app.services.object_storage import (
    create_resume_signed_url,
    delete_resume_objects,
    upload_resume_object,
)
from app.services.rate_limit import check_rate_limit, enforce_user_rate_limit, get_client_ip
from app.services.run_manager import (
    DurableWorker, RunInputConflict,
    cancel_run,
    enqueue_or_get_run,
    get_run,
    public_run, retry_scoring,
    list_user_runs,
    subscribe_run_sse,
)
from app.services.url_guard import validate_public_web_url
from app.services.apify_search import source_only
from app.services.user_keys import (
    clear_saved_github_credentials,
    clear_user_key,
    fetch_groq_catalog,
    get_effective_keys,
    get_saved_github_credentials,
    get_user_keys_status,
    save_saved_github_credentials,
    test_provider_key,
    upsert_user_keys,
)
from app.services.vector_store import (
    delete_kb_vectors,
    fetch_kb_vector,
    is_vector_configured,
    list_kb_vectors,
    upsert_kb_vector,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

_embedded_worker: DurableWorker | None = None


def _wake_worker() -> None:
    if _embedded_worker is not None:
        _embedded_worker.wake()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _embedded_worker
    cfg = get_settings()
    if (cfg.WORKER_MODE or "embedded").strip().lower() == "embedded":
        _embedded_worker = DurableWorker()
        _embedded_worker.start()
    try:
        async with (
            httpx.AsyncClient(timeout=httpx.Timeout(12, connect=4),
                              limits=httpx.Limits(max_connections=12, max_keepalive_connections=6)) as progress,
            httpx.AsyncClient(timeout=httpx.Timeout(10, connect=4),
                              limits=httpx.Limits(max_connections=4, max_keepalive_connections=2)) as groq,
        ):
            _app.state.progress_http = progress
            _app.state.groq_http = groq
            yield
    finally:
        if _embedded_worker is not None:
            _embedded_worker.stop(wait_seconds=5.0)
            _embedded_worker = None


app = FastAPI(
    title="AI Daily Job Matcher & Application Copilot API",
    version="1.0.0",
    lifespan=lifespan,
)


@app.exception_handler(RunInputConflict)
async def conflicting_workflow_request(request: Request, exc: RunInputConflict):
    return JSONResponse(status_code=409, content={"detail": str(exc)})


@app.exception_handler(RequestValidationError)
async def redact_key_validation_errors(request: Request, exc: RequestValidationError):
    if request.url.path == "/api/keys" or request.url.path.startswith("/api/keys/"):
        return JSONResponse(
            status_code=422,
            content={"detail": "Invalid connection fields. Check the selected provider and field lengths."},
        )
    return await request_validation_exception_handler(request, exc)



def _normalize_origin(raw: str) -> str:
    cleaned = (raw or "").strip().rstrip("/")
    if not cleaned:
        return ""
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return ""
    return f"{parsed.scheme}://{parsed.netloc}"


def _get_allowed_origins(cfg) -> list[str]:
    origins: set[str] = set()
    if not cfg.is_production:
        origins.update({"http://localhost:3000", "http://127.0.0.1:3000"})
    for raw_list in (cfg.FRONTEND_URL, cfg.ALLOWED_ORIGINS):
        if raw_list:
            for item in raw_list.split(","):
                normalized = _normalize_origin(item)
                if normalized:
                    origins.add(normalized)
    return sorted(origins)


settings = get_settings()
app.add_middleware(
    CORSMiddleware,
    allow_origins=_get_allowed_origins(settings),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Last-Event-ID", "Idempotency-Key"],
    expose_headers=["X-Page-Count", "X-Run-Id"],
)


MAX_UPLOAD_BYTES = 5 * 1024 * 1024


async def _read_bounded_upload(upload: UploadFile, max_bytes: int = MAX_UPLOAD_BYTES) -> bytes:
    """Read an uploaded file while capping total bytes to prevent memory exhaustion."""
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await upload.read(65536)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail="File exceeds 5 MB limit.",
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _safe_stream_error(exc: Exception) -> str:
    if isinstance(exc, ValueError):
        return str(exc)[:400]
    return "Operation failed. Check your API keys or input and try again."


# --- Pydantic Request Schemas ---
class KBItemCreate(BaseModel):
    title: str = Field(min_length=1, max_length=250)
    category: Literal["project", "story", "skill", "failure"]
    content: str = Field(min_length=1, max_length=15000)


class KBItemUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=250)
    category: Literal["project", "story", "skill", "failure"] | None = None
    content: str | None = Field(default=None, min_length=1, max_length=15000)


JobStatus = Literal[
    "new", "saved", "ready_to_apply", "applied", "shortlisted", "interview", "offer", "closed", "rejected",
]


class JobUpdate(BaseModel):
    status: JobStatus | None = None
    expected_status: JobStatus | None = None
    notes: str | None = Field(default=None, max_length=10000)


class AnswerUpdate(BaseModel):
    final_answer: str = Field(min_length=1, max_length=12000)


class NewAnswer(BaseModel):
    id: uuid.UUID
    question: str = Field(min_length=1, max_length=8000)
    final_answer: str = Field(min_length=1, max_length=12000)


class ManualJobRequest(BaseModel):
    application_url: str | None = Field(default=None, max_length=2048)
    jd_url: str | None = Field(default=None, max_length=2048)
    jd_text: str | None = Field(default=None, max_length=60000)


class GitHubConnectRequest(BaseModel):
    github_username: str | None = Field(default=None, max_length=100)
    github_token: str | None = Field(default=None, max_length=512)


class GitHubSelectedRepo(BaseModel):
    full_name: str = Field(min_length=1, max_length=200)
    name: str = Field(min_length=1, max_length=150)
    html_url: str = Field(default="", max_length=512)
    description: str = Field(default="", max_length=2000)
    language: str = Field(default="", max_length=64)
    topics: list[str] = Field(default_factory=list, max_length=30)
    user_notes: str = Field(default="", max_length=8000)


class GitHubImportRequest(BaseModel):
    github_username: str | None = Field(default=None, max_length=100)
    github_token: str | None = Field(default=None, max_length=512)
    repos: list[GitHubSelectedRepo] = Field(min_length=1, max_length=20)


class GitHubOAuthCallbackRequest(BaseModel):
    code: str = Field(min_length=1, max_length=512)
    state: str = Field(min_length=16, max_length=256)
    redirect_uri: str | None = Field(default=None, max_length=2048)


class UserKeysUpdateRequest(BaseModel):
    groq_api_key: str | None = Field(default=None, max_length=512)
    groq_model: str | None = Field(default=None, max_length=128)
    tavily_api_key: str | None = Field(default=None, max_length=512)
    voyage_api_key: str | None = Field(default=None, max_length=512)
    apify_api_token: str | None = Field(default=None, max_length=512)
    upstash_vector_rest_url: str | None = Field(default=None, max_length=512)
    upstash_vector_rest_token: str | None = Field(default=None, max_length=512)
    email_provider: str | None = Field(default=None, max_length=32)
    smtp_email: str | None = Field(default=None, max_length=256)
    smtp_app_password: str | None = Field(default=None, max_length=512)
    resend_api_key: str | None = Field(default=None, max_length=512)
    from_email: str | None = Field(default=None, max_length=256)
    s3_endpoint_url: str | None = Field(default=None, max_length=512)
    s3_bucket: str | None = Field(default=None, max_length=256)
    s3_region: str | None = Field(default=None, max_length=64)
    s3_access_key_id: str | None = Field(default=None, max_length=512)
    s3_secret_access_key: str | None = Field(default=None, max_length=512)


class ChatRequest(BaseModel):
    job_match_id: str = Field(min_length=1, max_length=100)
    message: str = Field(min_length=1, max_length=8000)
    custom_question: str | None = Field(default=None, max_length=8000)


class CopilotRequest(BaseModel):
    turn_id: uuid.UUID | None = None
    message: str = Field(min_length=1, max_length=8000)
    job_match_id: str | None = Field(default=None, max_length=100)
    conversation_id: uuid.UUID


class CopilotConversationRequest(BaseModel):
    job_match_id: uuid.UUID | None = None


class ProposalDecision(BaseModel):
    approve: bool


_SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
    "Connection": "keep-alive",
}


def _parse_cursor(last_event_id: str | None, after_id: int | None) -> int:
    if after_id is not None and after_id > 0:
        return after_id
    if last_event_id and last_event_id.strip().isdigit():
        return int(last_event_id.strip())
    return 0


def _durable_sse_response(run_id: str, user_id: str, after_id: int = 0) -> StreamingResponse:
    return StreamingResponse(
        subscribe_run_sse(run_id, user_id, after_id=after_id),
        media_type="text/event-stream",
        headers={**_SSE_HEADERS, "X-Run-Id": str(run_id)},
    )


# --- Health ---
@app.api_route("/health", methods=["GET", "HEAD"])
def health_check():
    return {"status": "ok"}


@app.get("/health/graphs")
def graph_health(response: Response):
    from app.graphs.health import check_graphs

    response.headers["Cache-Control"] = "no-store"
    try:
        check_graphs()
    except Exception:
        logger.exception("Graph readiness check failed")
        raise HTTPException(status_code=503, detail="Graph check failed") from None
    return {"status": "ok", "revision": os.getenv("RENDER_GIT_COMMIT", "local")[:12]}


# --- Durable Workflow Runs & Cron ---
class RunPipelineRequest(BaseModel):
    channels: list[Literal["tavily", "linkedin", "x"]] = Field(
        default_factory=lambda: ["tavily", "linkedin", "x"], min_length=1, max_length=3
    )


@app.post("/api/cron/daily-digest", status_code=status.HTTP_202_ACCEPTED)
def run_daily_digest_cron(
    request: Request,
    authorization: str | None = Header(default=None),
):
    """Triggered daily by GitHub Actions with CRON_SECRET; enqueues durable per-user runs with UTC-day idempotency."""
    check_rate_limit(f"cron_digest:ip:{get_client_ip(request)}", 20, 60)
    cfg = get_settings()
    expected = f"Bearer {cfg.CRON_SECRET}" if cfg.CRON_SECRET else ""
    if not cfg.CRON_SECRET or not authorization or not secrets.compare_digest(authorization, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid CRON_SECRET")

    supabase = get_supabase()
    utc_day = datetime.now(timezone.utc).date().isoformat()
    queued_count = reused_count = 0
    run_ids: list[str] = []
    errors: list[dict[str, str]] = []
    cursor = None
    while True:
        try:
            rows = supabase.rpc("enqueue_digest_page", {
                "p_day": utc_day, "p_after": cursor, "p_limit": 100,
            }).execute().data
        except Exception as exc:
            raise HTTPException(503, "Digest queue temporarily unavailable. Retry today's trigger.") from exc
        queued_page = False
        for row in rows:
            if row["outcome"] == "queued":
                queued_count += 1
                queued_page = True
            elif row["outcome"] == "reused":
                reused_count += 1
            else:
                reason = "Discovery already running" if row["outcome"] == "busy" else "Could not queue digest"
                errors.append({"user_id": row["owner_id"], "error": reason})
                continue
            run_ids.append(row["run_id"])
        if queued_page:
            _wake_worker()
        if len(rows) < 100:
            break
        cursor = rows[-1]["owner_id"]

    return {
        "status": "accepted",
        "queued": queued_count,
        "already_queued": reused_count,
        "run_ids": run_ids,
        "errors": errors,
    }


@app.get("/api/cron/runs")
def list_cron_runs(
    request: Request,
    limit: int = 50,
    authorization: str | None = Header(default=None),
):
    """Inspect per-user cron run statuses, retry counts, and recorded errors (authenticated via CRON_SECRET)."""
    check_rate_limit(f"cron_runs:ip:{get_client_ip(request)}", 30, 60)
    cfg = get_settings()
    expected = f"Bearer {cfg.CRON_SECRET}" if cfg.CRON_SECRET else ""
    if not cfg.CRON_SECRET or not authorization or not secrets.compare_digest(authorization, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid CRON_SECRET")

    rows = (
        get_supabase()
        .table("workflow_runs")
        .select("id, user_id, workflow_type, status, idempotency_key, attempt_count, max_attempts, error, result, started_at, finished_at, created_at")
        .eq("trigger_source", "cron")
        .order("created_at", desc=True)
        .limit(max(1, min(limit, 200)))
        .execute()
        .data
        or []
    )
    return {"runs": [public_run(row) for row in rows]}


@app.post("/api/cron/reconcile")
def run_orphan_reconciliation_cron(
    request: Request,
    dry_run: bool = False,
    max_users: int = 20,
    max_items_per_user: int = 100,
    authorization: str | None = Header(default=None),
):
    """Bounded maintenance endpoint to sweep orphaned resume objects and stale vectors."""
    check_rate_limit(f"cron_reconcile:ip:{get_client_ip(request)}", 10, 60)
    cfg = get_settings()
    expected = f"Bearer {cfg.CRON_SECRET}" if cfg.CRON_SECRET else ""
    if not cfg.CRON_SECRET or not authorization or not secrets.compare_digest(authorization, expected):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid CRON_SECRET")
    return reconcile_orphans_batch(
        max_users=max_users,
        max_items_per_user=max_items_per_user,
        dry_run=dry_run,
    )


@app.post("/api/maintenance/reconcile")
def reconcile_current_user_orphans(
    request: Request,
    dry_run: bool = False,
    user_id: str = Depends(get_current_user_id),
):
    """Allow an authenticated user to reconcile their own orphaned Storage objects and stale vectors."""
    enforce_user_rate_limit(request, user_id, "reconcile", 5, window_seconds=300)
    return reconcile_user_orphans(user_id=user_id, max_items=100, dry_run=dry_run)


@app.get("/api/runs")
def get_user_workflow_runs(
    workflow_type: str | None = None,
    limit: int = 20,
    user_id: str = Depends(get_current_user_id),
):
    return {"runs": list_user_runs(user_id, workflow_type=workflow_type, limit=limit)}


@app.get("/api/runs/{run_id}")
def get_user_workflow_run(
    run_id: uuid.UUID,
    user_id: str = Depends(get_current_user_id),
):
    run = get_run(str(run_id), user_id)
    if not run:
        raise HTTPException(status_code=404, detail="Workflow run not found.")
    return {"run": run}


@app.get("/api/runs/{run_id}/events")
async def get_workflow_run_events(
    run_id: uuid.UUID,
    request: Request,
    after_id: int = 0,
    limit: int = 100,
    user_id: str = Depends(get_current_user_id),
):
    cfg = get_settings()
    key = cfg.SUPABASE_SERVICE_ROLE_KEY
    headers = {"apikey": key}
    if not key.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {key}"
    try:
        response = await request.app.state.progress_http.post(
            f"{cfg.SUPABASE_URL.rstrip('/')}/rest/v1/rpc/workflow_progress",
            headers=headers,
            json={"p_owner": user_id, "p_run": str(run_id), "p_after": max(0, after_id),
                  "p_limit": max(1, min(limit, 200))},
        )
        response.raise_for_status()
        page = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(503, "Could not read workflow progress. Retry shortly.") from exc
    if not page:
        raise HTTPException(404, "Workflow run not found.")
    return {"run": public_run(page["run"]), "events": page["events"]}


@app.get("/api/runs/{run_id}/stream")
def stream_existing_workflow_run(
    run_id: uuid.UUID,
    after_id: int | None = None,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    user_id: str = Depends(get_current_user_id),
):
    """Reconnect to a durable workflow run SSE stream from Last-Event-ID or after_id cursor."""
    run = get_run(str(run_id), user_id)
    if not run:
        raise HTTPException(status_code=404, detail="Workflow run not found.")
    cursor = _parse_cursor(last_event_id, after_id)
    return _durable_sse_response(str(run_id), user_id, after_id=cursor)


@app.post("/api/runs/{run_id}/score/{group}")
def score_remaining(run_id: uuid.UUID, group: str, attempt: int, request: Request,
                    user_id: str = Depends(get_current_user_id)):
    enforce_user_rate_limit(request, user_id, "retry_scoring", 12, window_seconds=600)
    if not retry_scoring(user_id, str(run_id), group, attempt):
        raise HTTPException(status_code=409, detail="This batch changed. Refresh the search results.")
    _wake_worker()
    return {"status": "queued"}


@app.post("/api/runs/{run_id}/cancel")
def cancel_user_workflow_run(
    run_id: uuid.UUID,
    user_id: str = Depends(get_current_user_id),
):
    run = cancel_run(str(run_id), user_id)
    if not run:
        raise HTTPException(status_code=404, detail="Workflow run not found.")
    return {"run": run}


@app.post("/api/jobs/run-pipeline", status_code=status.HTTP_202_ACCEPTED)
def trigger_user_pipeline(
    request: Request,
    payload: RunPipelineRequest | None = None,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    user_id: str = Depends(get_current_user_id),
):
    """Manual trigger from /settings; enqueues a durable, deduplicated discovery run."""
    enforce_user_rate_limit(request, user_id, "run_pipeline", 5, window_seconds=600)
    supabase = get_supabase()
    profile_resp = (
        supabase.table("user_profiles")
        .select("user_id")
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )
    if not (profile_resp.data or []):
        raise HTTPException(status_code=404, detail="User profile not found. Complete onboarding first.")
    channels = (payload.channels if payload else None) or ["tavily", "linkedin", "x"]
    run, created = enqueue_or_get_run(
        user_id=user_id,
        workflow_type="daily_pipeline",
        payload={"channels": channels},
        idempotency_key=(idempotency_key or "").strip(),
        active_dedup_key="discovery",
        trigger_source="user",
    )
    if created:
        _wake_worker()
    return {"run": run, "created": created, "status": run["status"]}


@app.post("/api/jobs/run-pipeline/stream")
def stream_user_pipeline(
    request: Request,
    payload: RunPipelineRequest | None = None,
    after_id: int | None = None,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    user_id: str = Depends(get_current_user_id),
):
    """Enqueue (or attach to active) durable discovery run and stream persisted SSE events."""
    enforce_user_rate_limit(request, user_id, "run_pipeline", 5, window_seconds=600)
    supabase = get_supabase()
    profile_resp = (
        supabase.table("user_profiles")
        .select("user_id")
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )
    if not (profile_resp.data or []):
        raise HTTPException(status_code=404, detail="User profile not found. Complete onboarding first.")

    channels = (payload.channels if payload else None) or ["tavily", "linkedin", "x"]
    run, created = enqueue_or_get_run(
        user_id=user_id,
        workflow_type="daily_pipeline",
        payload={"channels": channels},
        idempotency_key=(idempotency_key or "").strip(),
        active_dedup_key="discovery",
        trigger_source="user",
    )
    if created:
        _wake_worker()

    cursor = _parse_cursor(last_event_id, after_id)
    return _durable_sse_response(str(run["id"]), user_id, after_id=cursor)


@app.post("/api/jobs/submit-manual/stream")
def stream_manual_job_submission(
    request: Request,
    payload: ManualJobRequest,
    after_id: int | None = None,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    user_id: str = Depends(get_current_user_id),
):
    """Enqueue durable manual opportunity analysis run and stream persisted SSE events."""
    enforce_user_rate_limit(request, user_id, "manual_job", 15, window_seconds=600)
    app_url = (payload.application_url or "").strip()
    jd_url = (payload.jd_url or "").strip()
    jd_text = (payload.jd_text or "").strip()
    if not app_url and not jd_url and not jd_text:
        raise HTTPException(
            status_code=400,
            detail="Provide an Application Form link, a Job Description link, or pasted JD text.",
        )

    try:
        if app_url:
            app_url = validate_public_web_url(app_url)
        if jd_url:
            jd_url = validate_public_web_url(jd_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    supabase = get_supabase()
    profile_resp = (
        supabase.table("user_profiles")
        .select("user_id")
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )
    if not (profile_resp.data or []):
        raise HTTPException(status_code=404, detail="User profile not found. Complete onboarding first.")

    dedup_basis = app_url or jd_url or hashlib.sha256(jd_text.encode("utf-8")).hexdigest()[:32]
    dedup_hash = hashlib.sha256(dedup_basis.encode("utf-8")).hexdigest()[:24]
    run, created = enqueue_or_get_run(
        user_id=user_id,
        workflow_type="manual_job",
        payload={"application_url": app_url, "jd_url": jd_url, "jd_text": jd_text},
        idempotency_key=(idempotency_key or "").strip(),
        active_dedup_key=f"manual:{dedup_hash}",
        trigger_source="user",
    )
    if created:
        _wake_worker()

    cursor = _parse_cursor(last_event_id, after_id)
    return _durable_sse_response(str(run["id"]), user_id, after_id=cursor)


# --- Resume Upload & Text Extraction ---
def _extract_text_from_bytes(filename: str, content: bytes) -> str:
    lower = filename.lower()
    if lower.endswith(".pdf"):
        from pypdf import PdfReader
        from pypdf.errors import PdfReadError

        try:
            reader = PdfReader(io.BytesIO(content))
            pages = [(page.extract_text() or "").strip() for page in reader.pages]
        except PdfReadError as exc:
            raise HTTPException(status_code=422, detail="Could not open this PDF. Upload a readable, unlocked copy.") from exc
        return "\n\n".join(text for text in pages if text)
    if lower.endswith(".docx"):
        from docx import Document

        doc = Document(io.BytesIO(content))
        return "\n".join(p.text for p in doc.paragraphs if p.text.strip())
    if lower.endswith((".txt", ".tex", ".md")):
        return content.decode("utf-8", errors="replace")
    raise HTTPException(
        status_code=400,
        detail="Unsupported file type. Upload a .pdf, .docx, .tex, .txt, or .md file.",
    )


@app.post("/api/resume/extract")
async def extract_resume_text(
    request: Request,
    file: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id),
):
    """Extract plain text from an uploaded resume (.pdf, .docx, .tex, .txt, .md)."""
    enforce_user_rate_limit(request, user_id, "resume_ops", 30, window_seconds=300)
    filename = file.filename or "resume.txt"
    raw_bytes = await _read_bounded_upload(file)
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    text = (await run_in_threadpool(_extract_text_from_bytes, filename, raw_bytes)).strip()
    if not text:
        raise HTTPException(
            status_code=422,
            detail="No selectable text was found. Upload a searchable PDF or paste your resume text.",
        )

    return {
        "filename": filename,
        "text": text,
        "characters": len(text),
    }


def _strip_latex_to_text(latex: str) -> str:
    """Convert LaTeX resume source to clean plain text for agent context (saves tokens)."""
    text = re.sub(r"%.*", "", latex)
    text = re.sub(r"\\documentclass.*?\\begin\{document\}", "", text, flags=re.S)
    text = text.replace(r"\end{document}", "")
    text = re.sub(r"\\href\{[^}]*\}\{([^}]*)\}", r"\1", text)
    text = re.sub(r"\\(?:textbf|textit|emph|underline|small|large|Large|LARGE|huge|scshape)\{([^}]*)\}", r"\1", text)
    text = re.sub(r"\\(?:section|subsection|subsubsection)\*?\{([^}]*)\}", r"\n\n\1\n", text)
    text = re.sub(r"\\item\b", "\n- ", text)
    text = re.sub(r"\\[a-zA-Z]+\*?(?:\[[^\]]*\])?", " ", text)
    text = text.replace("{", "").replace("}", "")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


class TailorLatexRequest(BaseModel):
    latex_content: str
    job_match_id: str | None = None
    missing_keywords: list[str] | None = None


@app.get("/api/resumes")
def list_resumes(
    limit: int = 50,
    offset: int = 0,
    user_id: str = Depends(get_current_user_id),
):
    """List resume metadata. Sign a single PDF only when the owner opens it."""
    page_limit = max(1, min(limit, 100))
    page_offset = max(0, offset)
    supabase = get_supabase()
    resp = (
        supabase.table("resumes")
        .select(
            "id, job_match_id, name, pdf_storage_path, is_active, created_at, updated_at, review_status"
        )
        .eq("user_id", user_id)
        .order("is_active", desc=True)
        .order("created_at", desc=True)
        .order("id", desc=True)
        .range(page_offset, page_offset + page_limit - 1)
        .execute()
    )
    rows = resp.data or []
    for row in rows:
        row["has_pdf"] = bool(row.pop("pdf_storage_path", None))
    return {
        "resumes": rows,
        "limit": page_limit,
        "offset": page_offset,
        "has_more": len(rows) == page_limit,
    }


@app.get("/api/resumes/{resume_id}/pdf")
def open_resume_pdf(resume_id: uuid.UUID, download: bool = False, user_id: str = Depends(get_current_user_id)):
    rows = (get_supabase().table("resumes").select("pdf_storage_path")
            .eq("user_id", user_id).eq("id", str(resume_id)).limit(1).execute().data)
    if not rows or not rows[0].get("pdf_storage_path"):
        raise HTTPException(404, "No PDF is available for this resume.")
    url = create_resume_signed_url(user_id, rows[0]["pdf_storage_path"], 300, download=download)
    if not url:
        raise HTTPException(503, "Could not open the PDF. Check your storage connection and retry.")
    return JSONResponse({"url": url}, headers={"Cache-Control": "private, no-store"})


@app.post("/api/resumes")
async def create_resume_version(
    request: Request,
    name: str = Form("Master Resume"),
    latex_content: str = Form(""),
    extracted_text: str = Form(""),
    set_active: bool = Form(True),
    pdf_file: UploadFile | None = File(default=None),
    tex_file: UploadFile | None = File(default=None),
    user_id: str = Depends(get_current_user_id),
):
    """Save a resume version (PDF and/or LaTeX) to Supabase Storage 'resumes' bucket & Postgres."""
    enforce_user_rate_limit(request, user_id, "resume_ops", 30, window_seconds=300)
    if len(latex_content) > 500_000 or len(extracted_text) > 200_000:
        raise HTTPException(status_code=400, detail="Resume content exceeds allowed size limit.")
    tex_bytes = await _read_bounded_upload(tex_file) if tex_file else None
    pdf_bytes = await _read_bounded_upload(pdf_file) if pdf_file else None
    return await run_in_threadpool(
        _save_resume, user_id, name, latex_content, extracted_text, set_active,
        pdf_bytes, pdf_file.filename if pdf_file else None, tex_bytes,
    )


def _change_resume(user_id: str, resume_id: str, action: str, data: dict | None = None) -> dict:
    row = get_supabase().rpc("change_resume_version", {
        "p_user_id": user_id, "p_id": resume_id, "p_action": action, "p_data": data or {},
    }).execute().data
    if not row:
        raise HTTPException(status_code=404, detail="Resume version not found")
    return row


def _save_resume(
    user_id: str, name: str, latex: str, text: str, active: bool,
    pdf: bytes | None, filename: str | None, source: bytes | None, *, typst: bool = False,
) -> dict:
    if source and not typst:
        latex = source.decode("utf-8", errors="replace")
    text = text.strip()
    if pdf and not text:
        text = _extract_text_from_bytes(filename or "resume.pdf", pdf).strip()
    if not text and latex.strip():
        text = _strip_latex_to_text(latex)
    if active and not text:
        raise HTTPException(status_code=422, detail="An active resume needs readable text.")
    if len(latex) > 500_000 or len(text) > 200_000:
        raise HTTPException(status_code=400, detail="Resume content exceeds allowed size limit.")

    resume_id = str(uuid.uuid4())
    paths = {}
    try:
        if source or latex.strip():
            ext, mime = ("typ", "text/plain; charset=utf-8") if typst else ("tex", "application/x-tex")
            paths["tex_storage_path"] = upload_resume_object(
                user_id, f"{user_id}/{resume_id}.{ext}", source or latex.encode(), mime)
        if pdf:
            paths["pdf_storage_path"] = upload_resume_object(
                user_id, f"{user_id}/{resume_id}.pdf", pdf, "application/pdf")
    except Exception:
        if paths:
            delete_resume_objects(user_id, list(paths.values()))
        raise

    try:
        saved = _change_resume(user_id, resume_id, "create", {
            **paths, "name": name.strip() or "Untitled Resume", "latex_content": latex,
            "extracted_text": text, "is_active": active,
        })
    except APIError as exc:
        # Only clean up confirmed database rejections. A timeout may follow a commit.
        if paths and re.fullmatch(r"[0-9A-Z]{5}", str(exc.code)):
            delete_resume_objects(user_id, list(paths.values()))
        raise
    saved["has_pdf"] = bool(saved.get("pdf_storage_path"))
    return {"resume": saved}


@app.patch("/api/resumes/{resume_id}/activate")
def activate_resume_version(resume_id: str, user_id: str = Depends(get_current_user_id)):
    rows = (get_supabase().table("resumes").select("extracted_text,latex_content")
            .eq("user_id", user_id).eq("id", resume_id).is_("job_match_id", "null")
            .limit(1).execute().data)
    if not rows:
        raise HTTPException(status_code=404, detail="Resume version not found")
    text = rows[0].get("extracted_text") or _strip_latex_to_text(rows[0].get("latex_content") or "")
    if not text.strip():
        raise HTTPException(status_code=422, detail="An active resume needs readable text.")
    return {"resume": _change_resume(user_id, resume_id, "activate", {"extracted_text": text})}


@app.delete("/api/resumes/{resume_id}")
def delete_resume_version(resume_id: str, user_id: str = Depends(get_current_user_id)):
    """Delete a resume version and remove its files from Supabase Storage."""
    target = _change_resume(user_id, resume_id, "delete")
    paths = [p for p in [target.get("pdf_storage_path"), target.get("tex_storage_path")] if p]
    if paths:
        delete_resume_objects(user_id, paths)

    return {"deleted": True}


# --- Jobs & Application Answers ---
@app.get("/api/jobs")
def list_jobs(
    status_filter: str | None = None,
    source_ats: str | None = None,
    min_score: int | None = None,
    limit: int = 50,
    offset: int = 0,
    include_jd: bool = False,
    compact: bool = False,
    job_ids: str | None = None,
    user_id: str = Depends(get_current_user_id),
):
    page_limit = max(1, min(limit, 100))
    page_offset = max(0, offset)
    cols = (
        "id, user_id, url, source_ats, company, title, compensation, match_score, "
        "missing_keywords, summary, why_match, status, applied_at, notes, created_at"
    )
    if compact:
        cols = "id,url,company,title,compensation,match_score,status,created_at"
    if include_jd:
        cols = f"{cols}, jd_markdown, resume_suggestions"

    supabase = get_supabase()
    requested_ids = []
    if job_ids is not None:
        try:
            requested_ids = [str(uuid.UUID(value)) for value in job_ids.split(",")]
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="Invalid job IDs") from exc
        if len(requested_ids) > 100:
            raise HTTPException(status_code=422, detail="Request up to 100 job IDs")

    def fetch(columns: str):
        query = supabase.table("job_matches").select(columns).eq("user_id", user_id)
        if requested_ids:
            query = query.in_("id", requested_ids)
        if status_filter:
            query = query.eq("status", status_filter)
        if source_ats:
            query = query.eq("source_ats", source_ats)
        if min_score is not None:
            query = query.gte("match_score", min_score)
        return query.order("created_at", desc=True).order("id", desc=True).range(page_offset, page_offset + page_limit - 1).execute()

    try:
        resp = fetch(f"{cols}, discovery_source_url")
    except APIError as exc:
        if exc.code not in {"42703", "PGRST204"} or "discovery_source_url" not in str(exc):
            raise
        resp = fetch(cols)
    rows = resp.data or []
    if include_jd:
        for job in rows:
            if source_only(job):
                job["source_only"] = True
    return {
        "jobs": rows,
        "limit": page_limit,
        "offset": page_offset,
        "has_more": len(rows) == page_limit,
    }


def _answer_page(user_id: str, job_id: str, after_id: str | None = None, limit: int = 100) -> dict:
    # IDs stay stable when a user edits an answer while another page is loading.
    size = max(1, min(limit, 100))
    query = (get_supabase().table("application_answers")
             .select("id,job_match_id,user_id,question,draft_answer,final_answer,updated_at")
             .eq("job_match_id", job_id).eq("user_id", user_id))
    if after_id:
        query = query.gt("id", after_id)
    rows = query.order("id").limit(size + 1).execute().data or []
    return {"answers": rows[:size], "next_answer_id": rows[size - 1]["id"] if len(rows) > size else None}


@app.get("/api/jobs/{job_id}/answers")
def list_job_answers(job_id: uuid.UUID, after_id: uuid.UUID | None = None, limit: int = 100,
                     user_id: str = Depends(get_current_user_id)):
    return _answer_page(user_id, str(job_id), str(after_id) if after_id else None, limit)


@app.get("/api/jobs/{job_id}")
async def get_job_detail(
    job_id: str,
    messages_limit: int = 100,
    messages_offset: int = 0,
    resume_id: uuid.UUID | None = None,
    user_id: str = Depends(get_current_user_id),
):
    msg_limit = max(1, min(messages_limit, 200))
    msg_offset = max(0, messages_offset)
    job_resp = await run_in_threadpool(
        lambda: get_supabase().table("job_matches")
        .select(
            "id, user_id, url, source_ats, company, title, compensation, jd_markdown, discovery_source_url, "
            "match_score, missing_keywords, resume_suggestions, summary, why_match, status, applied_at, notes, created_at"
        )
        .eq("id", job_id)
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    if not job_resp.data:
        raise HTTPException(status_code=404, detail="Job match not found")

    def conversation():
        answers_resp = _answer_page(user_id, job_id)
        chat_resp = (
            get_supabase().table("chat_messages")
            .select("id, job_match_id, user_id, role, content, created_at")
            .eq("job_match_id", job_id)
            .eq("user_id", user_id)
            .order("created_at", desc=False)
            .range(msg_offset, msg_offset + msg_limit - 1)
            .execute()
        )
        return answers_resp, chat_resp

    def application():
        mapped_query = (
            get_supabase().table("resumes")
            .select(
                "id, user_id, job_match_id, run_id, name, pdf_storage_path, tex_storage_path, "
                "latex_content, extracted_text, is_active, created_at, updated_at, review_status"
            )
            .eq("job_match_id", job_id)
            .eq("user_id", user_id)
        )
        if resume_id:
            mapped_query = mapped_query.eq("id", str(resume_id))
        mapped_resp = mapped_query.order("created_at", desc=True).limit(1).execute()
        mapped_resume = mapped_resp.data[0] if mapped_resp.data else None
        if mapped_resume:
            mapped_resume["has_pdf"] = bool(mapped_resume.get("pdf_storage_path"))

        packets = (get_supabase().table("application_packets").select("*")
                   .eq("user_id", user_id).eq("job_match_id", job_id)
                   .order("created_at", desc=True).order("id", desc=True).limit(1).execute().data or [])
        packet = packets[0] if packets else None
        return mapped_resume, packet

    (answers_resp, chat_resp), (mapped_resume, packet) = await asyncio.gather(
        run_in_threadpool(conversation), run_in_threadpool(application),
    )
    if packet and (packet.get("posting_url") != job_resp.data.get("url")
                   or not packet.get("resume_updated_at") or source_only(job_resp.data)):
        packet = None
    messages = chat_resp.data or []
    return {
        "job": {**job_resp.data, "source_only": source_only(job_resp.data)},
        **answers_resp,
        "messages": messages,
        "mapped_resume": mapped_resume,
        "packet": packet,
        "has_more_messages": len(messages) == msg_limit,
    }


@app.post("/api/jobs/{job_id}/answers/draft")
def queue_application_answer_drafts(
    job_id: uuid.UUID,
    request: Request,
    retry: bool = False,
    user_id: str = Depends(get_current_user_id),
):
    enforce_user_rate_limit(request, user_id, "draft_application_answers", 15, window_seconds=600)
    job = (
        get_supabase().table("job_matches").select("url,company,jd_markdown,discovery_source_url")
        .eq("id", str(job_id)).eq("user_id", user_id).limit(1).execute().data or []
    )
    if not job:
        raise HTTPException(status_code=404, detail="Job match not found.")
    url = job[0]["url"]
    if source_only(job[0]) or not url.startswith(("http://", "https://")):
        return {"run": None}
    # An explicit retry has its own idempotency key. Reopen the latest attempt
    # rather than returning an obsolete first failure after a successful retry.
    if not retry:
        latest = (get_supabase().table("workflow_runs").select("id,status,error")
                  .eq("user_id", user_id).eq("workflow_type", "manual_job")
                  .eq("active_dedup_key", f"application-answers:{job_id}")
                  .neq("status", "cancelled").order("created_at", desc=True)
                  .limit(1).execute().data or [])
        if latest:
            return {"run": latest[0], "cached": latest[0]["status"] == "succeeded"}
    run, created = enqueue_or_get_run(
        user_id=user_id,
        workflow_type="manual_job",
        payload={"application_url": url, "refresh_application_answers": True},
        idempotency_key="" if retry else f"application-answers:v1:{job_id}",
        active_dedup_key=f"application-answers:{job_id}",
        trigger_source="user",
    )
    if created:
        _wake_worker()
    return {"run": run}


class TailorStreamRequest(BaseModel):
    skills_to_add: list[str] = Field(default_factory=list, max_length=40)
    skills_to_remove: list[str] = Field(default_factory=list, max_length=40)
    theme: str = Field(default="engineeringresumes", max_length=64)


@app.post("/api/jobs/{job_id}/resume-suggestions")
def get_job_resume_suggestions(
    job_id: str,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    """Generate Skills-section additions and low-weight skills that can be removed for 1-page A4 fit."""
    enforce_user_rate_limit(request, user_id, "resume_suggestions", 20, window_seconds=300)
    return generate_resume_suggestions(user_id=user_id, job_match_id=job_id)


@app.post("/api/jobs/{job_id}/tailor-resume/stream")
def stream_tailor_resume_for_job(
    job_id: str,
    request: Request,
    payload: TailorStreamRequest | None = None,
    after_id: int | None = None,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    user_id: str = Depends(get_current_user_id),
):
    """Enqueue durable RenderCV resume tailoring run and stream persisted SSE events."""
    enforce_user_rate_limit(request, user_id, "tailor_resume", 12, window_seconds=600)
    owned = (
        get_supabase()
        .table("job_matches")
        .select("id")
        .eq("id", job_id)
        .eq("user_id", user_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not owned:
        raise HTTPException(status_code=404, detail="Job match not found")

    skills_to_add = (payload.skills_to_add if payload else []) or []
    skills_to_remove = (payload.skills_to_remove if payload else []) or []
    raw_theme = (payload.theme if payload else "engineeringresumes") or "engineeringresumes"
    theme = raw_theme if raw_theme in VALID_THEMES else "engineeringresumes"

    run, created = enqueue_or_get_run(
        user_id=user_id,
        workflow_type="tailor_resume",
        payload={
            "job_match_id": job_id,
            "skills_to_add": skills_to_add,
            "skills_to_remove": skills_to_remove,
            "theme": theme,
        },
        idempotency_key=(idempotency_key or "").strip(),
        active_dedup_key=f"tailor:{job_id}",
        trigger_source="user",
    )
    if created:
        _wake_worker()

    cursor = _parse_cursor(last_event_id, after_id)
    return _durable_sse_response(str(run["id"]), user_id, after_id=cursor)


@app.patch("/api/jobs/{job_id}")
def update_job(job_id: str, payload: JobUpdate, user_id: str = Depends(get_current_user_id)):
    supabase = get_supabase()
    updates: dict = {}
    if payload.status is not None:
        updates["status"] = payload.status
        if payload.status == "applied":
            updates["applied_at"] = datetime.now(timezone.utc).isoformat()
    if payload.notes is not None:
        updates["notes"] = payload.notes

    if not updates:
        return {"updated": False}

    query = (
        supabase.table("job_matches")
        .update(updates)
        .eq("id", job_id)
        .eq("user_id", user_id)
    )
    # A bookmark in an older tab must not overwrite a newer application stage.
    if payload.expected_status is not None:
        query = query.eq("status", payload.expected_status)
    resp = query.execute()
    if not resp.data:
        if payload.expected_status is not None:
            raise HTTPException(status_code=409, detail="This job changed or was removed. Refresh to see the latest status.")
        raise HTTPException(status_code=404, detail="Job match not found")
    return {"job": resp.data[0]}


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str, user_id: str = Depends(get_current_user_id)):
    """Permanently delete a job session, its mapped tailored resumes + Storage files, answers, and chat."""
    supabase = get_supabase()
    mapped = (
        supabase.table("resumes")
        .select("id, pdf_storage_path, tex_storage_path")
        .eq("job_match_id", job_id)
        .eq("user_id", user_id)
        .execute()
    )
    for row in mapped.data or []:
        paths = [p for p in [row.get("pdf_storage_path"), row.get("tex_storage_path")] if p]
        if paths:
            delete_resume_objects(user_id, paths)
        supabase.table("resumes").delete().eq("id", row["id"]).eq("user_id", user_id).execute()

    resp = (
        supabase.table("job_matches")
        .delete()
        .eq("id", job_id)
        .eq("user_id", user_id)
        .execute()
    )
    if not resp.data:
        raise HTTPException(status_code=404, detail="Job match not found")
    return {"deleted": True}


@app.patch("/api/answers/{answer_id}")
def update_answer(answer_id: str, payload: AnswerUpdate, user_id: str = Depends(get_current_user_id)):
    supabase = get_supabase()
    resp = (
        supabase.table("application_answers")
        .update(
            {
                "final_answer": payload.final_answer,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        )
        .eq("id", answer_id)
        .eq("user_id", user_id)
        .execute()
    )
    if not resp.data:
        raise HTTPException(status_code=404, detail="Answer not found")
    return {"answer": resp.data[0]}


@app.post("/api/jobs/{job_id}/answers")
def add_reviewed_answer(job_id: str, payload: NewAnswer, user_id: str = Depends(get_current_user_id)):
    db = get_supabase()
    job = db.table("job_matches").select("id").eq("id", job_id).eq("user_id", user_id).limit(1).execute()
    if not job.data:
        raise HTTPException(status_code=404, detail="Job match not found")
    question, answer = payload.question.strip(), payload.final_answer.strip()
    if not question or not answer:
        raise HTTPException(status_code=422, detail="Enter a question and answer.")
    # The browser keeps the same id when retrying a save after a lost response.
    table = db.table("application_answers")
    row = {"id": str(payload.id), "user_id": user_id, "job_match_id": job_id,
           "question": question, "draft_answer": answer, "final_answer": answer}
    saved = table.upsert(row, on_conflict="id", ignore_duplicates=True).execute()
    if saved.data:
        return {"answer": saved.data[0]}
    existing = table.select("*").eq("id", str(payload.id)).eq("user_id", user_id).eq("job_match_id", job_id).limit(1).execute()
    if existing.data and all(existing.data[0][k] == row[k] for k in ("question", "final_answer")):
        return {"answer": existing.data[0]}
    raise HTTPException(status_code=409, detail="This answer has changed. Reopen the saved answers.")


# --- Global Knowledge Base (Upstash Vector BYOK) ---
@app.get("/api/kb")
def list_kb_items(user_id: str = Depends(get_current_user_id)):
    keys = get_effective_keys(user_id)
    if not is_vector_configured(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token):
        return {"items": [], "vector_configured": False}
    try:
        items = list_kb_vectors(
            keys.upstash_vector_rest_url,
            keys.upstash_vector_rest_token,
            user_id,
        )
        return {"items": items, "vector_configured": True}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.warning("Upstash Vector list failed for user %s: %s", user_id, exc)
        raise HTTPException(
            status_code=502,
            detail="Could not load Knowledge Base vectors. Check your Upstash credentials.",
        )


@app.post("/api/kb")
def create_kb_item(
    payload: KBItemCreate,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    enforce_user_rate_limit(request, user_id, "kb_write", 60, window_seconds=60)
    keys = get_effective_keys(user_id)
    if not is_vector_configured(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token):
        raise HTTPException(
            status_code=400,
            detail="Upstash Vector credentials required. Add UPSTASH_VECTOR_REST_URL and UPSTASH_VECTOR_REST_TOKEN in Settings.",
        )
    if not keys.voyage_api_key:
        raise HTTPException(
            status_code=400,
            detail="Voyage AI API key required to embed Knowledge Base entries. Add it in Settings.",
        )

    item_id = str(uuid.uuid4())
    created_at = datetime.now(timezone.utc).isoformat()
    try:
        embedding = embed_document(f"{payload.title}\n{payload.content}", api_key=keys.voyage_api_key)
        upsert_kb_vector(
            url=keys.upstash_vector_rest_url,
            token=keys.upstash_vector_rest_token,
            user_id=user_id,
            item_id=item_id,
            vector=embedding,
            metadata={
                "title": payload.title,
                "category": payload.category,
                "content": payload.content,
                "created_at": created_at,
            },
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.error("Failed to create KB vector in Upstash: %s", exc)
        raise HTTPException(
            status_code=502,
            detail="Failed to store Knowledge Base item in Upstash Vector. Check your Upstash and Voyage keys.",
        )

    invalidate_embedding_cache()
    return {
        "item": {
            "id": item_id,
            "title": payload.title,
            "category": payload.category,
            "content": payload.content,
            "created_at": created_at,
            "embedded": True,
        }
    }


@app.put("/api/kb/{item_id}")
def update_kb_item(
    item_id: str,
    payload: KBItemUpdate,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    enforce_user_rate_limit(request, user_id, "kb_write", 60, window_seconds=60)
    keys = get_effective_keys(user_id)
    if not is_vector_configured(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token):
        raise HTTPException(status_code=400, detail="Upstash Vector credentials required in Settings.")
    if not keys.voyage_api_key:
        raise HTTPException(status_code=400, detail="Voyage AI API key required in Settings.")

    existing = fetch_kb_vector(
        keys.upstash_vector_rest_url,
        keys.upstash_vector_rest_token,
        user_id,
        item_id,
    )
    if not existing:
        raise HTTPException(status_code=404, detail="KB item not found in Upstash Vector")

    new_title = payload.title if payload.title is not None else existing["title"]
    new_category = payload.category if payload.category is not None else existing["category"]
    new_content = payload.content if payload.content is not None else existing["content"]
    created_at = existing.get("created_at") or datetime.now(timezone.utc).isoformat()

    try:
        embedding = embed_document(f"{new_title}\n{new_content}", api_key=keys.voyage_api_key)
        upsert_kb_vector(
            url=keys.upstash_vector_rest_url,
            token=keys.upstash_vector_rest_token,
            user_id=user_id,
            item_id=item_id,
            vector=embedding,
            metadata={
                "title": new_title,
                "category": new_category,
                "content": new_content,
                "created_at": created_at,
            },
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.error("Failed to update KB vector in Upstash: %s", exc)
        raise HTTPException(
            status_code=502,
            detail="Failed to update Knowledge Base item in Upstash Vector.",
        )

    invalidate_embedding_cache()
    return {
        "item": {
            "id": item_id,
            "title": new_title,
            "category": new_category,
            "content": new_content,
            "created_at": created_at,
            "embedded": True,
        }
    }


@app.delete("/api/kb/{item_id}")
def delete_kb_item(item_id: str, user_id: str = Depends(get_current_user_id)):
    keys = get_effective_keys(user_id)
    if not is_vector_configured(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token):
        raise HTTPException(status_code=400, detail="Upstash Vector credentials required in Settings.")
    delete_kb_vectors(
        keys.upstash_vector_rest_url,
        keys.upstash_vector_rest_token,
        user_id,
        [item_id],
    )
    invalidate_embedding_cache()
    return {"deleted": True}


@app.post("/api/kb/sync-embeddings")
def sync_kb_embeddings(request: Request, user_id: str = Depends(get_current_user_id)):
    """Sync missing legacy entries without overwriting newer Upstash edits."""
    enforce_user_rate_limit(request, user_id, "kb_sync", 5, window_seconds=600)
    keys = get_effective_keys(user_id)
    if not is_vector_configured(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token):
        raise HTTPException(status_code=400, detail="Upstash Vector credentials required in Settings.")
    if not keys.voyage_api_key:
        raise HTTPException(status_code=400, detail="Voyage AI API key required in Settings.")

    supabase = get_supabase()
    try:
        existing = list_kb_vectors(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token, user_id)
        known = {item["id"] for item in existing}
        rows = []
        while True:
            page = (supabase.table("knowledge_base_items")
                    .select("id,title,category,content,created_at").eq("user_id", user_id)
                    .order("id").range(len(rows), len(rows) + 99).execute().data)
            rows.extend(page)
            if len(page) < 100:
                break
    except Exception as exc:
        raise HTTPException(503, "Could not read both knowledge stores. Retry synchronization.") from exc

    results = []
    for row in rows:
        item = {"id": row["id"], "title": row["title"]}
        results.append(item)
        if row["id"] in known:
            item["status"] = "skipped"
            continue
        stage = "embedding"
        try:
            # Voyage already retries transient failures. Reuse its vector on write retries.
            vector = embed_document(f"{row['title']}\n{row['content']}", api_key=keys.voyage_api_key)
            stage = "storage"
            for attempt in range(3):
                try:
                    upsert_kb_vector(
                        url=keys.upstash_vector_rest_url, token=keys.upstash_vector_rest_token,
                        user_id=user_id, item_id=row["id"], vector=vector, metadata=row,
                    )
                    break
                except (httpx.TransportError, httpx.HTTPStatusError) as exc:
                    if attempt == 2 or (isinstance(exc, httpx.HTTPStatusError)
                                        and exc.response.status_code not in {408, 429, 500, 502, 503, 504}):
                        raise
                    time.sleep(0.5 * 2 ** attempt)
            item["status"] = "synced"
        except Exception as exc:
            logger.warning("Knowledge sync %s failed (%s)", stage, type(exc).__name__)
            item.update(status="failed", stage=stage)

    counts = {status: sum(item["status"] == status for item in results)
              for status in ("synced", "failed", "skipped")}
    return JSONResponse(content={**counts, "items": results}, status_code=207 if counts["failed"] else 200)


# --- GitHub Project -> Knowledge Base Agent ---
_OAUTH_STATES_LOCK = threading.Lock()
_OAUTH_STATES_FALLBACK: dict[str, dict[str, str]] = {}
_OAUTH_STATE_TTL = timedelta(minutes=10)
_ALLOWED_OAUTH_PATHS = {"/knowledge", "/auth/callback"}


def _get_saved_github_creds(user_id: str) -> tuple[str, str]:
    return get_saved_github_credentials(user_id)


def _validate_oauth_redirect_uri(cfg, redirect_uri: str | None) -> str:
    allowed = set(_get_allowed_origins(cfg))
    if not redirect_uri or not redirect_uri.strip():
        primary = _normalize_origin(cfg.FRONTEND_URL) or (next(iter(allowed)) if allowed else "http://localhost:3000")
        return f"{primary}/knowledge"

    raw = redirect_uri.strip()
    parsed = urlparse(raw)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(status_code=400, detail="Disallowed GitHub OAuth redirect URI.")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise HTTPException(status_code=400, detail="Disallowed GitHub OAuth redirect URI.")
    origin = f"{parsed.scheme}://{parsed.netloc}"
    if origin not in allowed or parsed.path not in _ALLOWED_OAUTH_PATHS:
        raise HTTPException(status_code=400, detail="Disallowed GitHub OAuth redirect URI.")
    return f"{origin}{parsed.path}"


def _save_oauth_state(state: str, user_id: str, redirect_uri: str) -> None:
    now = datetime.now(timezone.utc)
    expires_at = (now + _OAUTH_STATE_TTL).isoformat()
    supabase = get_supabase()
    try:
        supabase.table("github_oauth_states").insert(
            {
                "state": state,
                "user_id": user_id,
                "redirect_uri": redirect_uri,
                "expires_at": expires_at,
            }
        ).execute()
        return
    except Exception as exc:
        logger.warning("Falling back to in-memory GitHub OAuth state cache: %s", exc)

    with _OAUTH_STATES_LOCK:
        expired = [k for k, v in _OAUTH_STATES_FALLBACK.items() if v["expires_at"] <= now.isoformat()]
        for k in expired:
            _OAUTH_STATES_FALLBACK.pop(k, None)
        if len(_OAUTH_STATES_FALLBACK) >= 512:
            oldest = next(iter(_OAUTH_STATES_FALLBACK))
            _OAUTH_STATES_FALLBACK.pop(oldest, None)
        _OAUTH_STATES_FALLBACK[state] = {
            "user_id": user_id,
            "redirect_uri": redirect_uri,
            "expires_at": expires_at,
        }


def _consume_oauth_state(state: str, user_id: str, redirect_uri: str) -> None:
    now_iso = datetime.now(timezone.utc).isoformat()
    row: dict | None = None

    with _OAUTH_STATES_LOCK:
        if state in _OAUTH_STATES_FALLBACK:
            row = _OAUTH_STATES_FALLBACK.pop(state)

    if row is None:
        supabase = get_supabase()
        try:
            resp = (
                supabase.table("github_oauth_states")
                .delete()
                .eq("state", state)
                .eq("user_id", user_id)
                .execute()
            )
            rows = resp.data or []
            if rows:
                row = rows[0]
        except Exception as exc:
            logger.warning("GitHub OAuth state lookup error: %s", exc)

    if not row:
        raise HTTPException(status_code=400, detail="Invalid or expired GitHub OAuth state.")
    if row.get("user_id") != user_id:
        raise HTTPException(status_code=400, detail="Invalid or expired GitHub OAuth state.")
    if (row.get("expires_at") or "") <= now_iso:
        raise HTTPException(status_code=400, detail="GitHub OAuth session expired. Please try again.")
    if row.get("redirect_uri") != redirect_uri:
        raise HTTPException(status_code=400, detail="GitHub OAuth redirect URI mismatch.")


@app.get("/api/github/status")
def get_github_status(user_id: str = Depends(get_current_user_id)):
    cfg = get_settings()
    username, token = _get_saved_github_creds(user_id)
    return {
        "connected": bool(username or token),
        "github_username": username,
        "has_token": bool(token),
        "oauth_configured": bool(cfg.GITHUB_CLIENT_ID and cfg.GITHUB_CLIENT_SECRET),
    }


@app.get("/api/github/oauth/url")
def get_github_oauth_url(
    request: Request,
    redirect_uri: str | None = None,
    include_private: bool = False,
    user_id: str = Depends(get_current_user_id),
):
    """Build direct GitHub OAuth authorization URL with single-use cryptographic state."""
    enforce_user_rate_limit(request, user_id, "github_auth", 20, window_seconds=60)
    cfg = get_settings()
    if not cfg.GITHUB_CLIENT_ID or not cfg.GITHUB_CLIENT_SECRET:
        raise HTTPException(
            status_code=400,
            detail="GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are not configured in backend/.env.",
        )

    target_redirect = _validate_oauth_redirect_uri(cfg, redirect_uri)
    state = secrets.token_urlsafe(32)
    _save_oauth_state(state, user_id, target_redirect)
    scope = "read:user repo" if include_private else "read:user"

    params = urlencode(
        {
            "client_id": cfg.GITHUB_CLIENT_ID,
            "redirect_uri": target_redirect,
            "scope": scope,
            "state": state,
        }
    )
    return {"url": f"https://github.com/login/oauth/authorize?{params}"}


@app.post("/api/github/oauth/callback")
def github_oauth_callback(
    payload: GitHubOAuthCallbackRequest,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    """Verify state, exchange GitHub OAuth code, encrypt token in user_api_keys, and return repos."""
    import httpx

    enforce_user_rate_limit(request, user_id, "github_auth", 20, window_seconds=60)
    cfg = get_settings()
    if not cfg.GITHUB_CLIENT_ID or not cfg.GITHUB_CLIENT_SECRET:
        raise HTTPException(
            status_code=400,
            detail="GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are not configured in backend/.env.",
        )

    validated_redirect = _validate_oauth_redirect_uri(cfg, payload.redirect_uri)
    _consume_oauth_state(payload.state.strip(), user_id, validated_redirect)

    token_payload = {
        "client_id": cfg.GITHUB_CLIENT_ID,
        "client_secret": cfg.GITHUB_CLIENT_SECRET,
        "code": payload.code.strip(),
        "redirect_uri": validated_redirect,
    }

    with httpx.Client(timeout=15.0, follow_redirects=False) as client:
        tok_resp = client.post(
            "https://github.com/login/oauth/access_token",
            headers={"Accept": "application/json"},
            data=token_payload,
        )
        tok_data = tok_resp.json()

    access_token = tok_data.get("access_token", "")
    if not access_token:
        err_msg = tok_data.get("error_description") or tok_data.get("error") or "Failed to exchange GitHub OAuth code."
        raise HTTPException(status_code=400, detail=err_msg)

    try:
        resolved_username, repos = list_github_repos(token=access_token)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    try:
        save_saved_github_credentials(user_id, resolved_username, access_token)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not save GitHub access. Please reconnect.") from exc

    return {
        "connected": True,
        "github_username": resolved_username,
        "has_token": True,
        "repos": repos,
    }


@app.post("/api/github/connect")
def connect_github_and_list_repos(
    payload: GitHubConnectRequest,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    """Connect GitHub via username and/or OAuth/PAT token, encrypt token, and return repositories."""
    enforce_user_rate_limit(request, user_id, "github_auth", 20, window_seconds=60)
    saved_user, saved_token = _get_saved_github_creds(user_id)
    username = (payload.github_username or "").strip() or saved_user
    token = (payload.github_token or "").strip() or saved_token

    try:
        resolved_username, repos = list_github_repos(username=username, token=token)
    except GitHubCredentialsError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    try:
        save_saved_github_credentials(user_id, resolved_username, token)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not save GitHub access. Please reconnect.") from exc

    return {
        "connected": True,
        "github_username": resolved_username,
        "has_token": bool(token),
        "repos": repos,
    }


@app.post("/api/github/disconnect")
def disconnect_github(user_id: str = Depends(get_current_user_id)):
    try:
        clear_saved_github_credentials(user_id)
    except Exception as exc:
        raise HTTPException(status_code=503, detail="Could not confirm GitHub disconnection. Please retry.") from exc
    return {"connected": False}


@app.post("/api/github/import/stream")
def stream_github_project_import(
    payload: GitHubImportRequest,
    request: Request,
    after_id: int | None = None,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    user_id: str = Depends(get_current_user_id),
):
    """Enqueue durable GitHub KB LangGraph import run and stream persisted SSE events."""
    enforce_user_rate_limit(request, user_id, "github_import", 10, window_seconds=600)
    if not payload.repos:
        raise HTTPException(status_code=400, detail="Select at least one repository to import.")

    saved_user, saved_token = _get_saved_github_creds(user_id)
    username = (payload.github_username or "").strip() or saved_user
    token = (payload.github_token or "").strip() or saved_token
    if payload.github_token and payload.github_token.strip():
        try:
            save_saved_github_credentials(user_id, username, token)
        except Exception as exc:
            raise HTTPException(status_code=503, detail="Could not save GitHub access. Import was not queued.") from exc

    run, created = enqueue_or_get_run(
        user_id=user_id,
        workflow_type="github_import",
        payload={
            "github_username": username,
            "repos": [r.model_dump() for r in payload.repos],
        },
        idempotency_key=(idempotency_key or "").strip(),
        active_dedup_key="github_import",
        trigger_source="user",
    )
    if created:
        _wake_worker()

    cursor = _parse_cursor(last_event_id, after_id)
    return _durable_sse_response(str(run["id"]), user_id, after_id=cursor)


# --- Workspace copilot ---
@app.get("/api/copilot/conversations")
def list_copilot_conversations(
    limit: int = 50,
    offset: int = 0,
    user_id: str = Depends(get_current_user_id),
):
    page_limit = max(1, min(limit, 100))
    page_offset = max(0, offset)
    rows = (
        get_supabase()
        .table("copilot_conversations")
        .select("id,title,job_match_id,created_at,updated_at")
        .eq("user_id", user_id)
        .order("updated_at", desc=True)
        .range(page_offset, page_offset + page_limit - 1)
        .execute()
        .data
        or []
    )
    return {
        "conversations": rows,
        "limit": page_limit,
        "offset": page_offset,
        "has_more": len(rows) == page_limit,
    }


@app.post("/api/copilot/conversations")
def create_copilot_conversation(payload: CopilotConversationRequest, user_id: str = Depends(get_current_user_id)):
    db = get_supabase()
    job_id = str(payload.job_match_id) if payload.job_match_id else None
    if job_id:
        jobs = (db.table("job_matches").select("id").eq("user_id", user_id)
                .eq("id", job_id).limit(1).execute().data or [])
        if not jobs:
            raise HTTPException(status_code=404, detail="Application not found.")
    row = (db.table("copilot_conversations").insert({"user_id": user_id, "job_match_id": job_id})
           .execute().data[0])
    return {"conversation": row}


@app.delete("/api/copilot/conversations/{conversation_id}")
def delete_copilot_conversation(conversation_id: uuid.UUID, user_id: str = Depends(get_current_user_id)):
    # The conversation foreign keys cascade to its messages and proposals.
    rows = (get_supabase().table("copilot_conversations").delete()
            .eq("id", str(conversation_id)).eq("user_id", user_id).execute().data or [])
    if not rows:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return {"deleted": True}


@app.get("/api/copilot/jobs/{job_id}/history")
def job_conversation_history(job_id: uuid.UUID, user_id: str = Depends(get_current_user_id), limit: int = 20):
    db = get_supabase()
    rows = (db.table("copilot_conversations").select("id,title,job_match_id,updated_at")
            .eq("user_id", user_id).eq("job_match_id", str(job_id))
            .order("updated_at", desc=True).limit(1).execute().data)
    return _conversation_history(db, user_id, rows[0], limit, 0) if rows else None


@app.get("/api/copilot/conversations/{conversation_id}/messages")
def list_conversation_messages(
    conversation_id: uuid.UUID, user_id: str = Depends(get_current_user_id),
    limit: int = 100, offset: int = 0,
):
    db = get_supabase()
    own = (db.table("copilot_conversations").select("id,title,job_match_id,updated_at").eq("user_id", user_id)
           .eq("id", str(conversation_id)).limit(1).execute().data or [])
    if not own:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return _conversation_history(db, user_id, own[0], limit, offset)


@app.get("/api/copilot/default-conversation/messages")
def list_default_conversation_messages(
    user_id: str = Depends(get_current_user_id), limit: int = 100, offset: int = 0,
):
    conversation = ensure_default_conversation(user_id)
    return _conversation_history(get_supabase(), user_id, conversation, limit, offset)


def _conversation_history(db, user_id: str, conversation: dict, limit: int, offset: int):
    conversation_id = conversation["id"]
    page_size = max(1, min(limit, 100))
    page_offset = max(0, offset)
    newest = (db.table("copilot_messages").select("id,role,content,proposal_id,activity,job_match_id,artifact_refs")
            .eq("user_id", user_id).eq("conversation_id", str(conversation_id))
            .order("created_at", desc=True).order("sequence", desc=True).order("id", desc=True)
            .range(page_offset, page_offset + page_size).execute().data or [])
    rows = list(reversed(newest[:page_size]))
    proposal_ids = sorted({row["proposal_id"] for row in rows if row.get("proposal_id")})
    proposals = []
    if proposal_ids:
        proposals = (db.table("copilot_proposals").select("id,job_match_id,action,payload,status,expires_at")
                     .eq("user_id", user_id).eq("conversation_id", str(conversation_id))
                     .in_("id", proposal_ids).execute().data or [])
    by_id = {row["id"]: row for row in proposals}
    for row in rows:
        if row.get("proposal_id") in by_id:
            row["proposal"] = by_id[row["proposal_id"]]
    return {"conversation": conversation, "messages": rows,
            "next_offset": page_offset + page_size if len(newest) > page_size else None}


class ResumeReviewRequest(BaseModel):
    decision: Literal["approve", "reject"]


class ApplicationPacketRequest(BaseModel):
    resume_id: uuid.UUID | None = None
    destination_url: str | None = Field(default=None, max_length=2048)


class ApplicationOutcomeRequest(BaseModel):
    outcome: Literal["submitted", "not_submitted", "needs_follow_up"]
    receipt_url: str | None = Field(default=None, max_length=2048)
    note: str = Field(default="", max_length=2000)


class CopilotTurnRequest(BaseModel):
    turn_id: uuid.UUID | None = None
    message: str = Field(min_length=1, max_length=8000)
    conversation_id: uuid.UUID | None = None
    job_match_id: str | None = Field(default=None, max_length=100)


@app.get("/api/copilot/workspace")
async def get_copilot_workspace(user_id: str = Depends(get_current_user_id)):
    """Return default workspace conversation, conversations, top Picks, active runs, and pending reviews."""
    def threads():
        db = get_supabase()
        default_conv = ensure_default_conversation(user_id)
        convs = (
            db.table("copilot_conversations")
            .select("id,title,job_match_id,created_at,updated_at")
            .eq("user_id", user_id)
            .order("updated_at", desc=True)
            .limit(50)
            .execute()
            .data
            or []
        )
        return default_conv, convs

    def workspace():
        picks = (
            get_supabase().table("job_matches")
            .select("id,company,title,status,match_score,compensation,summary,missing_keywords,created_at")
            .eq("user_id", user_id)
            .in_("status", ["new", "saved", "ready_to_apply"])
            .order("match_score", desc=True)
            .order("created_at", desc=True)
            .limit(6)
            .execute()
            .data
            or []
        )
        active_runs = list_user_runs(user_id, limit=15, active_only=True)
        proposals = (
            get_supabase().table("copilot_proposals")
            .select("id,job_match_id,action,payload,created_at")
            .eq("user_id", user_id)
            .eq("status", "pending")
            .gt("expires_at", datetime.now(timezone.utc).isoformat())
            .order("created_at", desc=True)
            .limit(20)
            .execute()
            .data
            or []
        )
        return picks, active_runs, proposals

    (default_conv, convs), (picks, active_runs, proposals) = await asyncio.gather(
        run_in_threadpool(threads), run_in_threadpool(workspace),
    )
    return {
        "default_conversation": default_conv,
        "conversations": convs,
        "recent_cards": picks,
        "active_runs": active_runs,
        "pending_proposals": proposals,
    }


@app.get("/api/copilot/turns")
def list_copilot_turns(
    conversation_id: uuid.UUID | None = None,
    after: int = 0,
    limit: int = 100,
    user_id: str = Depends(get_current_user_id),
):
    db = get_supabase()
    cid = str(conversation_id) if conversation_id else str(ensure_default_conversation(user_id)["id"])
    own = (
        db.table("copilot_conversations")
        .select("id")
        .eq("user_id", user_id)
        .eq("id", cid)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not own:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    rows = (
        db.table("copilot_messages")
        .select("role,content,proposal_id,activity,job_match_id,created_at")
        .eq("user_id", user_id)
        .eq("conversation_id", cid)
        .order("created_at", desc=False)
        .range(max(0, after), max(0, after) + max(1, min(limit, 200)) - 1)
        .execute()
        .data
        or []
    )
    return {"conversation_id": cid, "turns": rows}


@app.post("/api/copilot/turns/stream")
async def stream_copilot_turn(
    payload: CopilotTurnRequest,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    enforce_user_rate_limit(request, user_id, "copilot_chat", 30, window_seconds=60)
    cid = str(payload.conversation_id) if payload.conversation_id else str((await run_in_threadpool(ensure_default_conversation, user_id))["id"])

    async def events():
        try:
            async for event in stream_copilot(user_id, payload.message, payload.job_match_id, cid,
                                              str(payload.turn_id) if payload.turn_id else None):
                if event.get("type") == "run.linked":
                    _wake_worker()
                yield f"data: {json.dumps(event)}\n\n"
            yield f"data: {json.dumps({'type': 'done', 'conversation_id': cid})}\n\n"
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("Workspace copilot turn failed: %s", exc)
            yield f"data: {json.dumps({'type': 'error', 'error': _safe_stream_error(exc)})}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream", headers=_SSE_HEADERS)


@app.get("/api/resumes/{resume_id}/changes")
def get_resume_changes(resume_id: str, user_id: str = Depends(get_current_user_id)):
    """Return original/tailored resume comparison and change-set metadata."""
    db = get_supabase()
    rows = (
        db.table("resumes")
        .select("id,user_id,job_match_id,name,extracted_text,pdf_storage_path,latex_content,created_at,source_resume_id,review_status,change_set,approved_at")
        .eq("id", resume_id)
        .eq("user_id", user_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not rows:
        raise HTTPException(status_code=404, detail="Resume version not found.")
    tailored = rows[0]
    original = None
    src_id = tailored.get("source_resume_id")
    if src_id:
        src_rows = (
            db.table("resumes")
            .select("id,name,extracted_text,pdf_storage_path,created_at")
            .eq("id", src_id)
            .eq("user_id", user_id)
            .limit(1)
            .execute()
            .data
            or []
        )
        original = src_rows[0] if src_rows else None
    for version in (original, tailored):
        if version:
            version["has_pdf"] = bool(version.get("pdf_storage_path"))

    return {
        "resume": tailored,
        "original": original,
        "change_set": tailored.get("change_set") or [],
        "review_status": tailored.get("review_status") or "needs_review",
    }


@app.post("/api/resumes/{resume_id}/review")
def review_tailored_resume(
    resume_id: str,
    payload: ResumeReviewRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Explicitly approve or reject a tailored resume version."""
    db = get_supabase()
    now_iso = datetime.now(timezone.utc).isoformat()
    new_status = "approved" if payload.decision == "approve" else "rejected"
    upd = {
        "review_status": new_status,
        "approved_at": now_iso if payload.decision == "approve" else None,
        "updated_at": now_iso,
    }
    res = (
        db.table("resumes")
        .update(upd)
        .eq("id", resume_id)
        .eq("user_id", user_id)
        .execute()
    )
    if not (res.data or []):
        raise HTTPException(status_code=404, detail="Resume version not found.")
    return {"resume": res.data[0]}


@app.post("/api/jobs/{job_id}/application-packet")
def create_or_refresh_application_packet(
    job_id: str,
    payload: ApplicationPacketRequest | None = None,
    user_id: str = Depends(get_current_user_id),
):
    """Create or refresh a hash-locked reviewable application packet for a job."""
    db = get_supabase()
    job_rows = (
        db.table("job_matches")
        .select("id,url,company,title,status,jd_markdown,discovery_source_url")
        .eq("id", job_id)
        .eq("user_id", user_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    if not job_rows:
        raise HTTPException(status_code=404, detail="Job match not found.")
    job = job_rows[0]
    if source_only(job):
        raise HTTPException(status_code=409, detail="Import the individual job link before preparing an application.")

    columns = "id,name,job_match_id,is_active,review_status,updated_at"
    def resume_query():
        return db.table("resumes").select(columns).eq("user_id", user_id)

    if payload and payload.resume_id:
        candidates = resume_query().eq("id", str(payload.resume_id)).limit(1).execute().data
    else:
        candidates = (resume_query().eq("job_match_id", job_id).order("created_at", desc=True)
                      .limit(1).execute().data)
        if not candidates:
            candidates = resume_query().eq("is_active", True).limit(1).execute().data
    if not candidates:
        raise HTTPException(status_code=409, detail="Select an approved resume first.")
    resume = candidates[0]
    if (resume.get("review_status") != "approved" or not resume.get("updated_at")
            or resume.get("job_match_id") not in (None, job_id)
            or (not resume.get("job_match_id") and not resume.get("is_active"))):
        raise HTTPException(status_code=409, detail="Review and approve a resume for this job first.")
    resume_id = resume["id"]

    page = _answer_page(user_id, job_id)
    answers = page["answers"]
    while page["next_answer_id"]:
        page = _answer_page(user_id, job_id, page["next_answer_id"])
        answers.extend(page["answers"])
    snapshot = [
        {"id": a["id"], "question": a["question"], "answer": a.get("final_answer") or a.get("draft_answer") or ""}
        for a in answers
    ]
    dest_url = ((payload.destination_url if payload else None) or job.get("url") or "").strip()
    if not dest_url or dest_url.startswith("manual://"):
        raise HTTPException(status_code=400, detail="Enter a public application link for this pasted job.")
    try:
        dest_url = validate_public_web_url(dest_url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    hash_input = json.dumps(
        {"resume_id": resume_id, "resume_updated_at": resume["updated_at"], "answers": snapshot, "destination_url": dest_url},
        sort_keys=True,
    )
    packet_hash = hashlib.sha256(hash_input.encode("utf-8")).hexdigest()
    now_iso = datetime.now(timezone.utc).isoformat()
    row = {
        "user_id": user_id,
        "job_match_id": job_id,
        "resume_id": resume_id,
        "resume_updated_at": resume["updated_at"],
        "resume_name": resume.get("name"),
        "posting_url": job["url"],
        "answers_snapshot": snapshot,
        "destination_url": dest_url,
        "packet_hash": packet_hash,
        "status": "draft",
        "approved_at": None,
        "updated_at": now_iso,
    }
    inserted = db.table("application_packets").insert(row).execute()
    return {"packet": inserted.data[0]}


@app.post("/api/application-packets/{packet_id}/approve")
def approve_application_packet(
    packet_id: uuid.UUID,
    user_id: str = Depends(get_current_user_id),
):
    """Lock reviewed packet as ready for external ATS submission."""
    return _review_packet(user_id, packet_id, "ready")


def _review_packet(user_id: str, packet_id: uuid.UUID, action: str,
                   receipt_url: str = "", note: str = "") -> dict:
    result = get_supabase().rpc("review_application_packet", {
        "p_user_id": user_id, "p_packet_id": str(packet_id), "p_action": action,
        "p_receipt_url": receipt_url, "p_note": note,
    }).execute().data
    if result.get("error"):
        code = 404 if result["error"] == "Application packet not found." else 409
        raise HTTPException(status_code=code, detail=result["error"])
    return result


@app.post("/api/application-packets/{packet_id}/outcome")
def record_application_packet_outcome(
    packet_id: uuid.UUID,
    payload: ApplicationOutcomeRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Record user-attested outcome after external ATS step; only sets 'applied' on 'submitted'."""
    receipt_url = (payload.receipt_url or "").strip()
    if receipt_url:
        try:
            receipt_url = validate_public_web_url(receipt_url)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    return _review_packet(user_id, packet_id, payload.outcome, receipt_url, payload.note.strip())


@app.post("/api/copilot/stream")
async def stream_workspace_copilot(
    payload: CopilotRequest,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    enforce_user_rate_limit(request, user_id, "copilot_chat", 30, window_seconds=60)
    async def events():
        try:
            async for event in stream_copilot(user_id, payload.message, payload.job_match_id,
                                              str(payload.conversation_id), str(payload.turn_id) if payload.turn_id else None):
                if event.get("type") == "run.linked":
                    _wake_worker()
                yield f"data: {json.dumps(event)}\n\n"
            yield 'data: {"type":"done"}\n\n'
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("Workspace copilot failed: %s", exc)
            yield f"data: {json.dumps({'type': 'error', 'error': _safe_stream_error(exc)})}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream", headers=_SSE_HEADERS)


class SearchProposalPreferences(BaseModel):
    target_roles: list[str] = Field(min_length=1, max_length=20)
    preferred_locations: list[str] = Field(max_length=20)
    years_experience: int = Field(ge=0, le=60)
    min_compensation: str = Field(max_length=200)


@app.patch("/api/copilot/proposals/{proposal_id}/search-preferences")
def update_search_proposal_preferences(
    proposal_id: uuid.UUID, payload: SearchProposalPreferences,
    user_id: str = Depends(get_current_user_id),
):
    filters = payload.model_dump()
    for field in ("target_roles", "preferred_locations"):
        filters[field] = list(dict.fromkeys(value.strip() for value in filters[field] if value.strip()))
        if any(len(value) > 150 for value in filters[field]):
            raise HTTPException(status_code=422, detail="Keep each role or location under 150 characters.")
    if not filters["target_roles"]:
        raise HTTPException(status_code=422, detail="Add at least one target role.")
    filters["min_compensation"] = filters["min_compensation"].strip()
    table = get_supabase().table("copilot_proposals")
    rows = (table.select("payload").eq("id", str(proposal_id)).eq("user_id", user_id)
            .eq("action", "find_jobs").limit(1).execute().data or [])
    if not rows:
        raise HTTPException(status_code=404, detail="Search proposal not found.")
    updated = (table.update({"payload": {**(rows[0]["payload"] or {}), **filters}})
               .eq("id", str(proposal_id)).eq("user_id", user_id).eq("action", "find_jobs")
               .eq("status", "pending").gt("expires_at", datetime.now(timezone.utc).isoformat())
               .execute().data or [])
    if not updated:
        raise HTTPException(status_code=409, detail="This search can no longer be edited.")
    return {"payload": updated[0]["payload"]}


@app.post("/api/copilot/proposals/{proposal_id}/resolve")
def resolve_copilot_proposal(
    proposal_id: uuid.UUID, payload: ProposalDecision, user_id: str = Depends(get_current_user_id),
):
    db = get_supabase()
    rows = (db.table("copilot_proposals").select("id,action,payload,status,expires_at")
            .eq("id", str(proposal_id)).eq("user_id", user_id).limit(1).execute().data or [])
    if not rows:
        raise HTTPException(status_code=404, detail="Proposal not found.")
    proposal = rows[0]
    if proposal["action"] == "find_jobs":
        try:
            result = db.rpc("resolve_search_proposal", {
                "p_proposal_id": str(proposal_id), "p_user_id": user_id, "p_approve": payload.approve,
            }).execute()
        except APIError as exc:
            if exc.code == "P0001":
                raise HTTPException(status_code=409, detail="Search plan expired or already resolved.") from exc
            raise
        if payload.approve:
            _wake_worker()
        return {"result": result.data}
    try:
        result = db.rpc("resolve_copilot_proposal", {
            "proposal_id": str(proposal_id), "owner_id": user_id, "approve": payload.approve,
        }).execute()
    except Exception as exc:
        logger.warning("Could not resolve copilot proposal %s: %s", proposal_id, exc)
        raise HTTPException(status_code=409, detail="Proposal expired, already resolved, or unavailable.") from exc
    return {"result": result.data}


@app.get("/api/copilot/proposals")
def list_copilot_proposals(user_id: str = Depends(get_current_user_id)):
    rows = (get_supabase().table("copilot_proposals").select("id,job_match_id,action,payload,created_at")
            .eq("user_id", user_id).eq("status", "pending")
            .gt("expires_at", datetime.now(timezone.utc).isoformat())
            .order("created_at", desc=True).limit(20).execute().data or [])
    return {"proposals": rows}


# --- Streaming LangGraph Job Chat ---
@app.post("/api/chat")
async def chat_with_job_copilot(
    payload: ChatRequest,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    """Stream a RAG-enabled LangGraph response for a specific job match."""
    enforce_user_rate_limit(request, user_id, "job_chat", 30, window_seconds=60)

    async def event_generator():
        try:
            async for event in stream_job_chat(
                user_id=user_id,
                job_match_id=payload.job_match_id,
                user_message=payload.message,
                custom_question=payload.custom_question,
            ):
                yield f"data: {json.dumps(event)}\n\n"
            yield f"data: {json.dumps({'type': 'done', 'done': True})}\n\n"
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("Chat streaming error: %s", exc)
            yield f"data: {json.dumps({'type': 'error', 'error': _safe_stream_error(exc)})}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers=_SSE_HEADERS,
    )


# --- Master Resume (RenderCV Formal ATS Workflow) ---
class MasterResumeSaveRequest(BaseModel):
    name: str = Field(default="Master Resume", max_length=120)
    theme: str = Field(default="engineeringresumes", max_length=64)
    data: StructuredResumeData


class RenderCVPreviewRequest(BaseModel):
    data: StructuredResumeData
    theme: str = "engineeringresumes"
    compact: bool = False


@app.get("/api/resumes/master")
def get_master_resume(user_id: str = Depends(get_current_user_id)):
    """Load the current resume and project context without creating a storage URL."""
    master_data, theme, row, plain_text = load_master_resume_record(user_id)
    kb_projects = retrieve_kb_projects_tool.invoke(
        {"user_id": user_id, "job_query": "", "top_k": 15}
    )

    return {
        "has_master_cv": master_data is not None,
        "name": (row or {}).get("name") or "Master Resume",
        "theme": theme,
        "data": master_data.model_dump() if master_data else None,
        "id": (row or {}).get("id"),
        "has_pdf": bool((row or {}).get("pdf_storage_path")),
        "pdf_url": None,
        "extracted_text": plain_text,
        "kb_projects": kb_projects,
    }


@app.put("/api/resumes/master")
def save_master_resume(
    payload: MasterResumeSaveRequest,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    """Save structured Master Resume Form, compile formal RenderCV A4 PDF, upload to Storage, and set active."""
    enforce_user_rate_limit(request, user_id, "resume_ops", 30, window_seconds=300)
    theme = payload.theme if payload.theme in VALID_THEMES else "engineeringresumes"

    try:
        pdf_bytes, typst_src, pages = compile_rendercv_pdf(
            payload.data, theme=theme, compact=False, auto_fit_one_page=True
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"RenderCV build error: {exc}") from exc
    except Exception as exc:
        logger.error("RenderCV build failure: %s", exc)
        raise HTTPException(status_code=422, detail="Could not compile resume PDF. Check section fields.") from exc

    saved_row = _save_resume(
        user_id, (payload.name or "Master Resume")[:120], serialize_master_cv(payload.data, theme=theme),
        structured_cv_to_text(payload.data), True, pdf_bytes, "resume.pdf", typst_src.encode(), typst=True,
    )["resume"]
    return {"resume": saved_row, "page_count": pages, "theme": theme}


@app.post("/api/resumes/render-preview")
def render_rendercv_preview(
    payload: RenderCVPreviewRequest,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    """Compile structured Master Resume Form to formal RenderCV A4 PDF bytes in-process (<0.3s)."""
    enforce_user_rate_limit(request, user_id, "resume_ops", 30, window_seconds=300)
    theme = payload.theme if payload.theme in VALID_THEMES else "engineeringresumes"
    try:
        pdf_bytes, _typ, pages = compile_rendercv_pdf(
            payload.data, theme=theme, compact=payload.compact, auto_fit_one_page=True
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=f"RenderCV preview error: {exc}") from exc
    except Exception as exc:
        logger.error("RenderCV preview failure: %s", exc)
        raise HTTPException(status_code=422, detail="Could not render resume preview.") from exc

    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "X-Page-Count": str(pages),
            "Access-Control-Expose-Headers": "X-Page-Count",
        },
    )


@app.post("/api/resumes/prefill-master")
async def prefill_master_resume_form(
    request: Request,
    pdf_file: UploadFile | None = File(default=None),
    user_id: str = Depends(get_current_user_id),
):
    """Parse an uploaded PDF (or existing extracted resume text) into structured Form JSON using Groq + KB project URLs."""
    enforce_user_rate_limit(request, user_id, "resume_ops", 30, window_seconds=300)
    if pdf_file is not None:
        raw_bytes = await _read_bounded_upload(pdf_file)
        if not raw_bytes:
            raise HTTPException(status_code=400, detail="Uploaded PDF is empty.")
        raw_text = (await run_in_threadpool(
            _extract_text_from_bytes, pdf_file.filename or "resume.pdf", raw_bytes
        )).strip()
        if not raw_text:
            raise HTTPException(status_code=422, detail="No selectable text was found. Upload a searchable PDF or paste your resume text.")
    else:
        _master, _theme, _row, existing_text = await run_in_threadpool(load_master_resume_record, user_id)
        raw_text = existing_text

    if not raw_text.strip():
        raise HTTPException(
            status_code=400,
            detail="No resume text or PDF provided to extract from.",
        )

    try:
        parsed = await run_in_threadpool(parse_resume_to_master_data, user_id, raw_text)
        return {"data": parsed.model_dump()}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.error("Auto-fill failed: %s", exc)
        raise HTTPException(status_code=422, detail="Could not parse resume fields. Check your Groq key or try pasting sections manually.") from exc


@app.post("/api/resumes/kb-suggestions")
def get_kb_resume_builder_suggestions(
    payload: StructuredResumeData,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    """Suggest missing projects, skills, and bullet improvements grounded in the user's Knowledge Base."""
    enforce_user_rate_limit(request, user_id, "resume_ops", 30, window_seconds=300)
    try:
        return suggest_kb_resume_advice(user_id, payload)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.error("KB resume suggestion error: %s", exc)
        raise HTTPException(status_code=422, detail="Could not generate Knowledge Base suggestions right now.") from exc


# --- Encrypted Per-User BYOK API Keys ---
@app.get("/api/keys")
def read_user_api_keys(user_id: str = Depends(get_current_user_id)):
    """Return masked status of user's stored BYOK API keys and permanent digest schedule."""
    try:
        return get_user_keys_status(user_id)
    except Exception as exc:
        logger.warning("Stored API key status unavailable (%s)", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Could not load saved connection settings. Try again.") from exc


@app.put("/api/keys")
def save_user_api_keys(
    payload: UserKeysUpdateRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Encrypt and store user's BYOK API keys in Supabase user_api_keys."""
    try:
        return upsert_user_keys(user_id, payload.model_dump())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.warning("Credential storage update failed (%s)", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Could not save this connection. Try again.") from exc


class GroqModelsLookupRequest(BaseModel):
    groq_api_key: str | None = Field(default=None, max_length=512)


class UserKeyTestRequest(BaseModel):
    provider: Literal["groq", "apify", "tavily", "voyage", "upstash", "resend", "s3"]
    groq_api_key: str | None = Field(default=None, max_length=512)
    groq_model: str | None = Field(default=None, max_length=128)
    apify_api_token: str | None = Field(default=None, max_length=512)
    tavily_api_key: str | None = Field(default=None, max_length=512)
    voyage_api_key: str | None = Field(default=None, max_length=512)
    upstash_vector_rest_url: str | None = Field(default=None, max_length=512)
    upstash_vector_rest_token: str | None = Field(default=None, max_length=512)
    resend_api_key: str | None = Field(default=None, max_length=512)
    from_email: str | None = Field(default=None, max_length=256)
    test_to_email: str | None = Field(default=None, max_length=256)
    s3_endpoint_url: str | None = Field(default=None, max_length=512)
    s3_bucket: str | None = Field(default=None, max_length=256)
    s3_region: str | None = Field(default=None, max_length=64)
    s3_access_key_id: str | None = Field(default=None, max_length=512)
    s3_secret_access_key: str | None = Field(default=None, max_length=512)


@app.post("/api/keys/groq-models")
async def list_groq_models_for_user(
    payload: GroqModelsLookupRequest,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    """Validate a Groq API key and list available chat models with rate-limit guidance."""
    enforce_user_rate_limit(request, user_id, "groq_models", 15, window_seconds=60)
    raw_key = (payload.groq_api_key or "").strip() or (await run_in_threadpool(get_effective_keys, user_id)).groq_api_key
    try:
        return await fetch_groq_catalog(request.app.state.groq_http, raw_key)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.warning("Groq models lookup failed: %s", exc)
        raise HTTPException(status_code=502, detail="Failed to contact Groq API. Check your key and try again.") from exc


@app.post("/api/keys/test")
def verify_user_api_key(
    payload: UserKeyTestRequest,
    request: Request,
    user_id: str = Depends(get_current_user_id),
):
    """Run a live health check against the requested provider using entered or saved BYOK keys."""
    enforce_user_rate_limit(request, user_id, "key_test", 15, window_seconds=60)
    try:
        return test_provider_key(
            user_id=user_id,
            provider=payload.provider,
            overrides=payload.model_dump(exclude={"test_to_email"}),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.warning("Key verification error (%s, %s)", payload.provider, type(exc).__name__)
        return {
            "ok": False,
            "provider": payload.provider,
            "message": "Connection check failed. Check your credentials and try again.",
        }


@app.delete("/api/keys/{key_name}")
def remove_user_api_key(key_name: str, user_id: str = Depends(get_current_user_id)):
    """Clear a specific stored API key for the current user."""
    try:
        return clear_user_key(user_id, key_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

