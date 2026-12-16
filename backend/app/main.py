import asyncio
import io
import json
import logging
import re
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from fastapi import BackgroundTasks, Depends, FastAPI, File, Form, Header, HTTPException, Response, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.config import get_settings
from app.db import get_current_user_id, get_supabase
from app.graphs.daily_pipeline import daily_pipeline_graph, manual_job_graph
from app.graphs.github_kb_agent import github_kb_graph, list_github_repos
from app.graphs.job_chat import stream_job_chat
from app.graphs.copilot import stream_copilot
from app.graphs.resume_tailor import (
    generate_resume_suggestions,
    load_master_resume_record,
    parse_resume_to_master_data,
    resume_tailor_graph,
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
from app.services.embeddings import embed_document
from app.services.object_storage import (
    create_resume_signed_url,
    delete_resume_objects,
    upload_resume_object,
)
from app.services.user_keys import (
    clear_user_key,
    fetch_available_groq_models,
    get_effective_keys,
    get_user_keys_status,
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

app = FastAPI(title="AI Daily Job Matcher & Application Copilot API", version="1.0.0")

settings = get_settings()
allowed_origins = {
    "http://localhost:3000",
    "http://127.0.0.1:3000",
}
if settings.FRONTEND_URL:
    for origin in settings.FRONTEND_URL.split(","):
        cleaned = origin.strip().rstrip("/")
        if cleaned:
            allowed_origins.add(cleaned)

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(allowed_origins),
    allow_origin_regex=r"https://.*\.vercel\.app",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# --- Pydantic Request Schemas ---
class KBItemCreate(BaseModel):
    title: str
    category: str
    content: str


class KBItemUpdate(BaseModel):
    title: str | None = None
    category: str | None = None
    content: str | None = None


class JobUpdate(BaseModel):
    status: str | None = None
    notes: str | None = None


class AnswerUpdate(BaseModel):
    final_answer: str


class NewAnswer(BaseModel):
    id: uuid.UUID
    question: str = Field(min_length=1, max_length=8000)
    final_answer: str = Field(min_length=1)


class ManualJobRequest(BaseModel):
    application_url: str | None = None
    jd_url: str | None = None
    jd_text: str | None = None


class GitHubConnectRequest(BaseModel):
    github_username: str | None = None
    github_token: str | None = None


class GitHubSelectedRepo(BaseModel):
    full_name: str
    name: str
    html_url: str = ""
    description: str = ""
    language: str = ""
    topics: list[str] = []
    user_notes: str = ""


class GitHubImportRequest(BaseModel):
    github_username: str | None = None
    github_token: str | None = None
    repos: list[GitHubSelectedRepo]


class GitHubOAuthCallbackRequest(BaseModel):
    code: str
    redirect_uri: str | None = None


class UserKeysUpdateRequest(BaseModel):
    groq_api_key: str | None = None
    groq_model: str | None = None
    tavily_api_key: str | None = None
    voyage_api_key: str | None = None
    apify_api_token: str | None = None
    upstash_vector_rest_url: str | None = None
    upstash_vector_rest_token: str | None = None
    email_provider: str | None = None
    smtp_email: str | None = None
    smtp_app_password: str | None = None
    resend_api_key: str | None = None
    from_email: str | None = None
    s3_endpoint_url: str | None = None
    s3_bucket: str | None = None
    s3_region: str | None = None
    s3_access_key_id: str | None = None
    s3_secret_access_key: str | None = None


class ChatRequest(BaseModel):
    job_match_id: str
    message: str
    custom_question: str | None = None


class CopilotRequest(BaseModel):
    message: str = Field(min_length=1, max_length=8000)
    job_match_id: str | None = None
    conversation_id: uuid.UUID


class CopilotConversationRequest(BaseModel):
    job_match_id: uuid.UUID | None = None


class ProposalDecision(BaseModel):
    approve: bool


_LANGGRAPH_EXECUTOR = ThreadPoolExecutor(max_workers=6)
_CRON_EXECUTOR = ThreadPoolExecutor(max_workers=2)

_SSE_HEADERS = {
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
    "Connection": "keep-alive",
}


def _sse_response(queue: asyncio.Queue[dict | None]) -> StreamingResponse:
    """Wrap an asyncio.Queue in an SSE StreamingResponse with 12s keep-alive heartbeats."""
    async def event_generator():
        try:
            while True:
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=12.0)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
                    continue
                if item is None:
                    break
                yield f"data: {json.dumps(item)}\n\n"
        except asyncio.CancelledError:
            raise

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers=_SSE_HEADERS,
    )


# --- Health ---
@app.api_route("/health", methods=["GET", "HEAD"])
def health_check():
    return {"status": "ok"}


# --- Cron & Pipeline ---
class RunPipelineRequest(BaseModel):
    channels: list[str] = ["tavily", "linkedin", "x"]


def _run_pipeline_for_profile(profile: dict, channels: list[str] | None = None) -> dict:
    result = daily_pipeline_graph.invoke(
        {
            "user_profile": profile,
            "channels": channels or ["tavily", "linkedin", "x"],
            "search_plan": {},
            "search_queries": [],
            "social_queries": [],
            "search_urls": [],
            "social_posts": [],
            "extracted_jobs": [],
            "jobs_to_analyze": [],
            "analyzed_jobs": [],
            "email_status": "pending",
        }
    )
    return {
        "user_id": profile["user_id"],
        "jobs_found": len(result.get("analyzed_jobs") or []),
        "email_status": result.get("email_status", "unknown"),
    }


def _run_cron_batch(profiles: list[dict]) -> None:
    """Execute daily pipeline for onboarded users with bounded concurrency (max 2)."""
    def _run_one(profile: dict) -> None:
        try:
            _run_pipeline_for_profile(profile, channels=["tavily", "linkedin", "x"])
        except Exception as exc:
            logger.error("Pipeline failed for user %s: %s", profile.get("user_id"), exc)

    futures = [_CRON_EXECUTOR.submit(_run_one, p) for p in profiles]
    for fut in futures:
        fut.result()


@app.post("/api/cron/daily-digest", status_code=status.HTTP_202_ACCEPTED)
def run_daily_digest_cron(
    background_tasks: BackgroundTasks,
    authorization: str | None = Header(default=None),
):
    """Triggered daily by GitHub Actions with CRON_SECRET; queues batch in background (202 Accepted)."""
    cfg = get_settings()
    expected = f"Bearer {cfg.CRON_SECRET}" if cfg.CRON_SECRET else ""
    if not cfg.CRON_SECRET or authorization != expected:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid CRON_SECRET")

    supabase = get_supabase()
    profiles_resp = (
        supabase.table("user_profiles")
        .select("*")
        .eq("onboarding_completed", True)
        .execute()
    )
    profiles = profiles_resp.data or []
    if profiles:
        background_tasks.add_task(_run_cron_batch, profiles)

    return {"status": "accepted", "queued": len(profiles)}


@app.post("/api/jobs/run-pipeline")
def trigger_user_pipeline(
    payload: RunPipelineRequest | None = None,
    user_id: str = Depends(get_current_user_id),
):
    """Manual trigger from /settings 'Run Scraper Now' button."""
    supabase = get_supabase()
    profile_resp = (
        supabase.table("user_profiles")
        .select("*")
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    if not profile_resp.data:
        raise HTTPException(status_code=404, detail="User profile not found. Complete onboarding first.")
    channels = (payload.channels if payload else None) or ["tavily", "linkedin", "x"]
    return _run_pipeline_for_profile(profile_resp.data, channels=channels)


@app.post("/api/jobs/run-pipeline/stream")
async def stream_user_pipeline(
    payload: RunPipelineRequest | None = None,
    user_id: str = Depends(get_current_user_id),
):
    """Stream live LangGraph agent thinking, company verification, and experience checks via SSE."""
    supabase = get_supabase()
    profile_resp = (
        supabase.table("user_profiles")
        .select("*")
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    if not profile_resp.data:
        raise HTTPException(status_code=404, detail="User profile not found. Complete onboarding first.")

    profile = profile_resp.data
    channels = (payload.channels if payload else None) or ["tavily", "linkedin", "x"]
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    def emit(event: dict) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, event)

    def run_sync() -> None:
        try:
            res = daily_pipeline_graph.invoke(
                {
                    "user_profile": profile,
                    "channels": channels,
                    "search_plan": {},
                    "search_queries": [],
                    "social_queries": [],
                    "search_urls": [],
                    "social_posts": [],
                    "extracted_jobs": [],
                    "jobs_to_analyze": [],
                    "analyzed_jobs": [],
                    "email_status": "pending",
                },
                config={"configurable": {"emit": emit}},
            )
            emit({
                "step": "complete",
                "status": "done",
                "jobs_found": len(res.get("analyzed_jobs") or []),
                "email_status": res.get("email_status", "unknown"),
                "message": (
                    f"Finished! {len(res.get('analyzed_jobs') or [])} new job(s) matched "
                    f"(Email: {res.get('email_status', 'unknown')})."
                ),
            })
        except Exception as exc:
            logger.error("Streaming pipeline error: %s", exc)
            emit({"step": "error", "status": "error", "message": str(exc)})
        finally:
            loop.call_soon_threadsafe(queue.put_nowait, None)

    loop.run_in_executor(_LANGGRAPH_EXECUTOR, run_sync)

    return _sse_response(queue)


@app.post("/api/jobs/submit-manual/stream")
async def stream_manual_job_submission(
    payload: ManualJobRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Extract user-provided Application Form and/or JD link, score against Resume+KB, and save."""
    app_url = (payload.application_url or "").strip()
    jd_url = (payload.jd_url or "").strip()
    jd_text = (payload.jd_text or "").strip()
    if not app_url and not jd_url and not jd_text:
        raise HTTPException(
            status_code=400,
            detail="Provide an Application Form link, a Job Description link, or pasted JD text.",
        )

    supabase = get_supabase()
    profile_resp = (
        supabase.table("user_profiles")
        .select("*")
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    if not profile_resp.data:
        raise HTTPException(status_code=404, detail="User profile not found. Complete onboarding first.")

    profile = profile_resp.data
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    def emit(event: dict) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, event)

    def run_sync() -> None:
        try:
            res = manual_job_graph.invoke(
                {
                    "user_profile": profile,
                    "manual_application_url": app_url,
                    "manual_jd_url": jd_url,
                    "manual_jd_text": jd_text,
                    "extracted_jobs": [],
                    "jobs_to_analyze": [],
                    "analyzed_jobs": [],
                },
                config={"configurable": {"emit": emit}},
            )
            analyzed = res.get("analyzed_jobs") or []
            saved_job = analyzed[0] if analyzed else None
            emit({
                "step": "complete",
                "status": "done" if saved_job else "warning",
                "job_id": saved_job["id"] if saved_job else None,
                "job": saved_job,
                "message": (
                    f"Ready! {saved_job.get('company', 'Company')} — {saved_job.get('title', 'Role')} "
                    f"({saved_job.get('match_score', 0)}% match)."
                    if saved_job
                    else "Could not save or match this opportunity. Check the messages above."
                ),
            })
        except Exception as exc:
            logger.error("Manual job submission error: %s", exc)
            emit({"step": "error", "status": "error", "message": str(exc)})
        finally:
            loop.call_soon_threadsafe(queue.put_nowait, None)

    loop.run_in_executor(_LANGGRAPH_EXECUTOR, run_sync)

    return _sse_response(queue)


# --- Resume Upload & Text Extraction ---
def _extract_text_from_bytes(filename: str, content: bytes) -> str:
    lower = filename.lower()
    if lower.endswith(".pdf"):
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(content))
        pages = [page.extract_text() or "" for page in reader.pages]
        return "\n\n".join(p.strip() for p in pages if p.strip())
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
    file: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id),
):
    """Extract plain text from an uploaded resume (.pdf, .docx, .tex, .txt, .md)."""
    filename = file.filename or "resume.txt"
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw_bytes) > 5 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File exceeds 5 MB limit.")

    text = _extract_text_from_bytes(filename, raw_bytes).strip()
    if not text:
        raise HTTPException(
            status_code=422,
            detail="Could not extract text from file. If it is a scanned PDF, paste text directly.",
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
def list_resumes(user_id: str = Depends(get_current_user_id)):
    """List all saved resume versions for the current user with signed Storage URLs."""
    supabase = get_supabase()
    resp = (
        supabase.table("resumes")
        .select("*")
        .eq("user_id", user_id)
        .order("is_active", desc=True)
        .order("created_at", desc=True)
        .execute()
    )
    rows = resp.data or []
    for row in rows:
        row["pdf_url"] = create_resume_signed_url(user_id, row.get("pdf_storage_path"), 3600)
    return {"resumes": rows}


@app.post("/api/resumes")
async def create_resume_version(
    name: str = Form("Master Resume"),
    latex_content: str = Form(""),
    extracted_text: str = Form(""),
    set_active: bool = Form(True),
    pdf_file: UploadFile | None = File(default=None),
    tex_file: UploadFile | None = File(default=None),
    user_id: str = Depends(get_current_user_id),
):
    """Save a resume version (PDF and/or LaTeX) to Supabase Storage 'resumes' bucket & Postgres."""
    supabase = get_supabase()
    resume_id = str(uuid.uuid4())
    pdf_path: str | None = None
    tex_path: str | None = None

    final_latex = latex_content
    final_text = extracted_text.strip()

    if tex_file is not None:
        tex_bytes = await tex_file.read()
        if tex_bytes:
            final_latex = tex_bytes.decode("utf-8", errors="replace")
            tex_path = upload_resume_object(
                user_id, f"{user_id}/{resume_id}.tex", tex_bytes, "application/x-tex"
            )
    elif final_latex.strip():
        tex_path = upload_resume_object(
            user_id,
            f"{user_id}/{resume_id}.tex",
            final_latex.encode("utf-8"),
            "application/x-tex",
        )

    if pdf_file is not None:
        pdf_bytes = await pdf_file.read()
        if pdf_bytes:
            if not final_text:
                final_text = _extract_text_from_bytes(
                    pdf_file.filename or "resume.pdf", pdf_bytes
                ).strip()
            pdf_path = upload_resume_object(
                user_id, f"{user_id}/{resume_id}.pdf", pdf_bytes, "application/pdf"
            )

    if not final_text and final_latex.strip():
        final_text = _strip_latex_to_text(final_latex)

    if set_active:
        supabase.table("resumes").update({"is_active": False}).eq("user_id", user_id).execute()

    insert_res = (
        supabase.table("resumes")
        .insert(
            {
                "id": resume_id,
                "user_id": user_id,
                "name": name.strip() or "Untitled Resume",
                "pdf_storage_path": pdf_path,
                "tex_storage_path": tex_path,
                "latex_content": final_latex,
                "extracted_text": final_text,
                "is_active": set_active,
            }
        )
        .execute()
    )

    if set_active and final_text:
        supabase.table("user_profiles").update(
            {
                "resume_text": final_text,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        ).eq("user_id", user_id).execute()

    saved_row = insert_res.data[0]
    saved_row["pdf_url"] = create_resume_signed_url(user_id, pdf_path, 3600)

    return {"resume": saved_row}


@app.patch("/api/resumes/{resume_id}/activate")
def activate_resume_version(resume_id: str, user_id: str = Depends(get_current_user_id)):
    """Select a resume version as active and sync its plain extracted text to user_profiles."""
    supabase = get_supabase()
    target = (
        supabase.table("resumes")
        .select("*")
        .eq("id", resume_id)
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    if not target.data:
        raise HTTPException(status_code=404, detail="Resume version not found")

    row = target.data
    plain_text = (row.get("extracted_text") or "").strip()
    if not plain_text and row.get("latex_content"):
        plain_text = _strip_latex_to_text(row["latex_content"])

    supabase.table("resumes").update({"is_active": False}).eq("user_id", user_id).execute()
    updated = (
        supabase.table("resumes")
        .update(
            {
                "is_active": True,
                "extracted_text": plain_text,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        )
        .eq("id", resume_id)
        .eq("user_id", user_id)
        .execute()
    )

    if plain_text:
        supabase.table("user_profiles").update(
            {
                "resume_text": plain_text,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        ).eq("user_id", user_id).execute()

    return {"resume": updated.data[0]}


@app.delete("/api/resumes/{resume_id}")
def delete_resume_version(resume_id: str, user_id: str = Depends(get_current_user_id)):
    """Delete a resume version and remove its files from Supabase Storage."""
    supabase = get_supabase()
    target = (
        supabase.table("resumes")
        .select("pdf_storage_path, tex_storage_path")
        .eq("id", resume_id)
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    if not target.data:
        raise HTTPException(status_code=404, detail="Resume version not found")

    paths = [p for p in [target.data.get("pdf_storage_path"), target.data.get("tex_storage_path")] if p]
    if paths:
        delete_resume_objects(user_id, paths)

    supabase.table("resumes").delete().eq("id", resume_id).eq("user_id", user_id).execute()
    return {"deleted": True}


# --- Jobs & Application Answers ---
@app.get("/api/jobs")
def list_jobs(
    status_filter: str | None = None,
    source_ats: str | None = None,
    min_score: int | None = None,
    user_id: str = Depends(get_current_user_id),
):
    supabase = get_supabase()
    query = (
        supabase.table("job_matches")
        .select("*")
        .eq("user_id", user_id)
        .order("created_at", desc=True)
    )
    if status_filter:
        query = query.eq("status", status_filter)
    if source_ats:
        query = query.eq("source_ats", source_ats)
    if min_score is not None:
        query = query.gte("match_score", min_score)

    resp = query.execute()
    return {"jobs": resp.data or []}


@app.get("/api/jobs/{job_id}")
def get_job_detail(job_id: str, user_id: str = Depends(get_current_user_id)):
    supabase = get_supabase()
    job_resp = (
        supabase.table("job_matches")
        .select("*")
        .eq("id", job_id)
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    if not job_resp.data:
        raise HTTPException(status_code=404, detail="Job match not found")

    answers_resp = (
        supabase.table("application_answers")
        .select("*")
        .eq("job_match_id", job_id)
        .eq("user_id", user_id)
        .execute()
    )
    chat_resp = (
        supabase.table("chat_messages")
        .select("*")
        .eq("job_match_id", job_id)
        .eq("user_id", user_id)
        .order("created_at", desc=False)
        .execute()
    )
    mapped_resp = (
        supabase.table("resumes")
        .select("*")
        .eq("job_match_id", job_id)
        .eq("user_id", user_id)
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    mapped_resume = mapped_resp.data[0] if mapped_resp.data else None
    if mapped_resume and mapped_resume.get("pdf_storage_path"):
        mapped_resume["pdf_url"] = create_resume_signed_url(
            user_id, mapped_resume["pdf_storage_path"], 3600
        )

    return {
        "job": job_resp.data,
        "answers": answers_resp.data or [],
        "messages": chat_resp.data or [],
        "mapped_resume": mapped_resume,
    }


class TailorStreamRequest(BaseModel):
    skills_to_add: list[str] = []
    skills_to_remove: list[str] = []
    theme: str = "engineeringresumes"


@app.post("/api/jobs/{job_id}/resume-suggestions")
def get_job_resume_suggestions(job_id: str, user_id: str = Depends(get_current_user_id)):
    """Generate Skills-section additions and low-weight skills that can be removed for 1-page A4 fit."""
    return generate_resume_suggestions(user_id=user_id, job_match_id=job_id)


@app.post("/api/jobs/{job_id}/tailor-resume/stream")
async def stream_tailor_resume_for_job(
    job_id: str,
    payload: TailorStreamRequest | None = None,
    user_id: str = Depends(get_current_user_id),
):
    """Run LangGraph + RenderCV formal ATS pipeline: lock Master Resume, retrieve KB projects, tailor skills/projects, check A4 fit, and store PDF."""
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict | None] = asyncio.Queue()
    skills_to_add = (payload.skills_to_add if payload else []) or []
    skills_to_remove = (payload.skills_to_remove if payload else []) or []
    raw_theme = (payload.theme if payload else "engineeringresumes") or "engineeringresumes"
    theme = raw_theme if raw_theme in VALID_THEMES else "engineeringresumes"

    def emit(event: dict) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, event)

    def run_sync() -> None:
        try:
            res = resume_tailor_graph.invoke(
                {
                    "user_id": user_id,
                    "job_match_id": job_id,
                    "theme": theme,
                    "skills_to_add": skills_to_add,
                    "skills_to_remove": skills_to_remove,
                    "job_match": {},
                    "master_cv": None,
                    "base_resume_text": "",
                    "kb_projects": [],
                    "grounding_context": "",
                    "suggestions": [],
                    "structured_cv": {},
                    "pdf_bytes": None,
                    "typst_source": "",
                    "grounded_score": "",
                    "critique": "",
                    "a4_fit": False,
                    "page_count": 0,
                    "revision_count": 0,
                    "saved_resume": {},
                },
                config={"configurable": {"emit": emit}},
            )
            if not res.get("saved_resume"):
                raise ValueError(f"Resume needs revision. {res.get('critique') or 'Review your master resume and selected skills.'}")
            emit({
                "step": "complete",
                "status": "done",
                "message": "Your tailored PDF is saved to this application.",
                "saved_resume": res.get("saved_resume"),
            })
        except Exception as exc:
            logger.error("Tailor resume stream error: %s", exc)
            emit({"step": "error", "status": "error", "message": str(exc)})
        finally:
            loop.call_soon_threadsafe(queue.put_nowait, None)

    loop.run_in_executor(_LANGGRAPH_EXECUTOR, run_sync)

    return _sse_response(queue)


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

    resp = (
        supabase.table("job_matches")
        .update(updates)
        .eq("id", job_id)
        .eq("user_id", user_id)
        .execute()
    )
    if not resp.data:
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
    except Exception as exc:
        logger.warning("Upstash Vector list failed for user %s: %s", user_id, exc)
        raise HTTPException(status_code=502, detail=f"Upstash Vector error: {exc}")


@app.post("/api/kb")
def create_kb_item(payload: KBItemCreate, user_id: str = Depends(get_current_user_id)):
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
    except Exception as exc:
        logger.error("Failed to create KB vector in Upstash: %s", exc)
        raise HTTPException(status_code=502, detail=f"Failed to store vector in Upstash: {exc}")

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
def update_kb_item(item_id: str, payload: KBItemUpdate, user_id: str = Depends(get_current_user_id)):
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
    except Exception as exc:
        logger.error("Failed to update KB vector in Upstash: %s", exc)
        raise HTTPException(status_code=502, detail=f"Failed to update vector in Upstash: {exc}")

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
    return {"deleted": True}


@app.post("/api/kb/sync-embeddings")
def sync_kb_embeddings(user_id: str = Depends(get_current_user_id)):
    """Re-embed Upstash items and migrate any legacy Supabase knowledge_base_items into Upstash Vector."""
    keys = get_effective_keys(user_id)
    if not is_vector_configured(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token):
        raise HTTPException(status_code=400, detail="Upstash Vector credentials required in Settings.")
    if not keys.voyage_api_key:
        raise HTTPException(status_code=400, detail="Voyage AI API key required in Settings.")

    supabase = get_supabase()
    existing_upstash = list_kb_vectors(
        keys.upstash_vector_rest_url,
        keys.upstash_vector_rest_token,
        user_id,
    )
    existing_ids = {item["id"] for item in existing_upstash}

    synced = 0
    # 1) Migrate any legacy pgvector rows that are not yet in Upstash Vector
    try:
        legacy_resp = (
            supabase.table("knowledge_base_items")
            .select("id, title, category, content, created_at")
            .eq("user_id", user_id)
            .execute()
        )
        for row in legacy_resp.data or []:
            if row["id"] in existing_ids:
                continue
            emb = embed_document(f"{row['title']}\n{row['content']}", api_key=keys.voyage_api_key)
            upsert_kb_vector(
                url=keys.upstash_vector_rest_url,
                token=keys.upstash_vector_rest_token,
                user_id=user_id,
                item_id=row["id"],
                vector=emb,
                metadata={
                    "title": row["title"],
                    "category": row.get("category") or "project",
                    "content": row["content"],
                    "created_at": row.get("created_at") or datetime.now(timezone.utc).isoformat(),
                },
            )
            synced += 1
    except Exception as exc:
        logger.warning("Legacy KB migration check skipped/failed: %s", exc)

    return {"synced": synced}


# --- GitHub Project -> Knowledge Base Agent ---
def _get_saved_github_creds(user_id: str) -> tuple[str, str]:
    supabase = get_supabase()
    try:
        resp = (
            supabase.table("user_profiles")
            .select("github_username, github_token")
            .eq("user_id", user_id)
            .single()
            .execute()
        )
        data = resp.data or {}
        return (data.get("github_username") or ""), (data.get("github_token") or "")
    except Exception:
        return "", ""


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
    redirect_uri: str | None = None,
    user_id: str = Depends(get_current_user_id),
):
    """Build direct GitHub OAuth authorization URL (independent of Supabase manual linking)."""
    from urllib.parse import urlencode

    cfg = get_settings()
    if not cfg.GITHUB_CLIENT_ID or not cfg.GITHUB_CLIENT_SECRET:
        raise HTTPException(
            status_code=400,
            detail="GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are not configured in backend/.env.",
        )

    target_redirect = (redirect_uri or f"{cfg.FRONTEND_URL.rstrip('/')}/knowledge").strip()
    params = urlencode(
        {
            "client_id": cfg.GITHUB_CLIENT_ID,
            "redirect_uri": target_redirect,
            "scope": "read:user repo",
            "state": user_id,
        }
    )
    return {"url": f"https://github.com/login/oauth/authorize?{params}"}


@app.post("/api/github/oauth/callback")
def github_oauth_callback(
    payload: GitHubOAuthCallbackRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Exchange GitHub OAuth code for access token, save to user_profiles, and return repos."""
    import httpx

    cfg = get_settings()
    if not cfg.GITHUB_CLIENT_ID or not cfg.GITHUB_CLIENT_SECRET:
        raise HTTPException(
            status_code=400,
            detail="GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET are not configured in backend/.env.",
        )

    token_payload = {
        "client_id": cfg.GITHUB_CLIENT_ID,
        "client_secret": cfg.GITHUB_CLIENT_SECRET,
        "code": payload.code.strip(),
    }
    if payload.redirect_uri:
        token_payload["redirect_uri"] = payload.redirect_uri.strip()

    with httpx.Client(timeout=15.0) as client:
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

    supabase = get_supabase()
    try:
        supabase.table("user_profiles").update(
            {
                "github_username": resolved_username,
                "github_token": access_token,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        ).eq("user_id", user_id).execute()
    except Exception as exc:
        logger.warning("Could not persist GitHub OAuth creds to user_profiles: %s", exc)

    return {
        "connected": True,
        "github_username": resolved_username,
        "has_token": True,
        "repos": repos,
    }


@app.post("/api/github/connect")
def connect_github_and_list_repos(
    payload: GitHubConnectRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Connect GitHub via username and/or OAuth/PAT token, persist, and return repositories."""
    saved_user, saved_token = _get_saved_github_creds(user_id)
    username = (payload.github_username or "").strip() or saved_user
    token = (payload.github_token or "").strip() or saved_token

    try:
        resolved_username, repos = list_github_repos(username=username, token=token)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    supabase = get_supabase()
    try:
        supabase.table("user_profiles").update(
            {
                "github_username": resolved_username,
                "github_token": token,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        ).eq("user_id", user_id).execute()
    except Exception as exc:
        logger.warning("Could not persist GitHub creds to user_profiles (run schema migration?): %s", exc)

    return {
        "connected": True,
        "github_username": resolved_username,
        "has_token": bool(token),
        "repos": repos,
    }


@app.post("/api/github/disconnect")
def disconnect_github(user_id: str = Depends(get_current_user_id)):
    supabase = get_supabase()
    try:
        supabase.table("user_profiles").update(
            {
                "github_username": "",
                "github_token": "",
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        ).eq("user_id", user_id).execute()
    except Exception:
        pass
    return {"connected": False}


@app.post("/api/github/import/stream")
async def stream_github_project_import(
    payload: GitHubImportRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Run the dedicated GitHub KB LangGraph agent on selected repos + user descriptions."""
    if not payload.repos:
        raise HTTPException(status_code=400, detail="Select at least one repository to import.")

    saved_user, saved_token = _get_saved_github_creds(user_id)
    username = (payload.github_username or "").strip() or saved_user
    token = (payload.github_token or "").strip() or saved_token

    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    def emit(event: dict) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, event)

    def run_sync() -> None:
        try:
            res = github_kb_graph.invoke(
                {
                    "user_id": user_id,
                    "github_username": username,
                    "github_token": token,
                    "selected_repos": [r.model_dump() for r in payload.repos],
                    "fetched_projects": [],
                    "synthesized_items": [],
                    "saved_items": [],
                },
                config={"configurable": {"emit": emit}},
            )
            saved_items = res.get("saved_items") or []
            emit({
                "step": "complete",
                "status": "done",
                "saved_items": saved_items,
                "message": f"Imported {len(saved_items)} GitHub project(s) into your Knowledge Base!",
            })
        except Exception as exc:
            logger.error("GitHub KB import error: %s", exc)
            emit({"step": "error", "status": "error", "message": str(exc)})
        finally:
            loop.call_soon_threadsafe(queue.put_nowait, None)

    loop.run_in_executor(_LANGGRAPH_EXECUTOR, run_sync)

    return _sse_response(queue)


# --- Workspace copilot ---
@app.get("/api/copilot/conversations")
def list_copilot_conversations(user_id: str = Depends(get_current_user_id)):
    rows = (get_supabase().table("copilot_conversations")
            .select("id,title,job_match_id,created_at,updated_at")
            .eq("user_id", user_id).order("updated_at", desc=True).limit(100).execute().data or [])
    return {"conversations": rows}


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


@app.get("/api/copilot/conversations/{conversation_id}/messages")
def list_conversation_messages(conversation_id: uuid.UUID, user_id: str = Depends(get_current_user_id)):
    db = get_supabase()
    own = (db.table("copilot_conversations").select("id").eq("user_id", user_id)
           .eq("id", str(conversation_id)).limit(1).execute().data or [])
    if not own:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    rows = (db.table("copilot_messages").select("role,content,proposal_id,activity,job_match_id")
            .eq("user_id", user_id).eq("conversation_id", str(conversation_id))
            .order("created_at", desc=False).limit(100).execute().data or [])
    proposals = (db.table("copilot_proposals").select("id,job_match_id,action,payload,status,expires_at")
                 .eq("user_id", user_id).eq("conversation_id", str(conversation_id))
                 .limit(100).execute().data or [])
    by_id = {row["id"]: row for row in proposals}
    for row in rows:
        if row.get("proposal_id") in by_id:
            row["proposal"] = by_id[row["proposal_id"]]
    return {"messages": rows}


@app.post("/api/copilot/stream")
async def stream_workspace_copilot(payload: CopilotRequest, user_id: str = Depends(get_current_user_id)):
    async def events():
        try:
            async for event in stream_copilot(user_id, payload.message, payload.job_match_id,
                                              str(payload.conversation_id)):
                yield f"data: {json.dumps(event)}\n\n"
            yield 'data: {"type":"done"}\n\n'
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("Workspace copilot failed: %s", exc)
            yield f"data: {json.dumps({'type': 'error', 'error': str(exc)})}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream", headers=_SSE_HEADERS)


@app.post("/api/copilot/proposals/{proposal_id}/resolve")
def resolve_copilot_proposal(
    proposal_id: uuid.UUID, payload: ProposalDecision, user_id: str = Depends(get_current_user_id),
):
    try:
        result = get_supabase().rpc("resolve_copilot_proposal", {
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
    user_id: str = Depends(get_current_user_id),
):
    """Stream a RAG-enabled LangGraph response for a specific job match."""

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
            yield f"data: {json.dumps({'type': 'error', 'error': str(exc)})}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers=_SSE_HEADERS,
    )


# --- Resume Upload & Text Extraction ---
def _extract_text_from_bytes(filename: str, content: bytes) -> str:
    lower = filename.lower()
    if lower.endswith(".pdf"):
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(content))
        pages = [page.extract_text() or "" for page in reader.pages]
        return "\n\n".join(p.strip() for p in pages if p.strip())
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
    file: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id),
):
    """Extract plain text from an uploaded resume (.pdf, .docx, .tex, .txt, .md)."""
    filename = file.filename or "resume.txt"
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(raw_bytes) > 5 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File exceeds 5 MB limit.")

    text = _extract_text_from_bytes(filename, raw_bytes).strip()
    if not text:
        raise HTTPException(
            status_code=422,
            detail="Could not extract text from file. If it is a scanned PDF, paste text directly.",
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
def list_resumes(user_id: str = Depends(get_current_user_id)):
    """List all saved resume versions for the current user with signed Storage URLs."""
    supabase = get_supabase()
    resp = (
        supabase.table("resumes")
        .select("*")
        .eq("user_id", user_id)
        .order("is_active", desc=True)
        .order("created_at", desc=True)
        .execute()
    )
    rows = resp.data or []
    for row in rows:
        row["pdf_url"] = create_resume_signed_url(user_id, row.get("pdf_storage_path"), 3600)
    return {"resumes": rows}


@app.post("/api/resumes")
async def create_resume_version(
    name: str = Form("Master Resume"),
    latex_content: str = Form(""),
    extracted_text: str = Form(""),
    set_active: bool = Form(True),
    pdf_file: UploadFile | None = File(default=None),
    tex_file: UploadFile | None = File(default=None),
    user_id: str = Depends(get_current_user_id),
):
    """Save a resume version (PDF and/or LaTeX) to Supabase Storage 'resumes' bucket & Postgres."""
    supabase = get_supabase()
    resume_id = str(uuid.uuid4())
    pdf_path: str | None = None
    tex_path: str | None = None

    final_latex = latex_content
    final_text = extracted_text.strip()

    if tex_file is not None:
        tex_bytes = await tex_file.read()
        if tex_bytes:
            final_latex = tex_bytes.decode("utf-8", errors="replace")
            tex_path = upload_resume_object(
                user_id, f"{user_id}/{resume_id}.tex", tex_bytes, "application/x-tex"
            )
    elif final_latex.strip():
        tex_path = upload_resume_object(
            user_id,
            f"{user_id}/{resume_id}.tex",
            final_latex.encode("utf-8"),
            "application/x-tex",
        )

    if pdf_file is not None:
        pdf_bytes = await pdf_file.read()
        if pdf_bytes:
            if not final_text:
                final_text = _extract_text_from_bytes(
                    pdf_file.filename or "resume.pdf", pdf_bytes
                ).strip()
            pdf_path = upload_resume_object(
                user_id, f"{user_id}/{resume_id}.pdf", pdf_bytes, "application/pdf"
            )

    if not final_text and final_latex.strip():
        final_text = _strip_latex_to_text(final_latex)

    if set_active:
        supabase.table("resumes").update({"is_active": False}).eq("user_id", user_id).execute()

    insert_res = (
        supabase.table("resumes")
        .insert(
            {
                "id": resume_id,
                "user_id": user_id,
                "name": name.strip() or "Untitled Resume",
                "pdf_storage_path": pdf_path,
                "tex_storage_path": tex_path,
                "latex_content": final_latex,
                "extracted_text": final_text,
                "is_active": set_active,
            }
        )
        .execute()
    )

    if set_active and final_text:
        supabase.table("user_profiles").update(
            {
                "resume_text": final_text,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        ).eq("user_id", user_id).execute()

    saved_row = insert_res.data[0]
    saved_row["pdf_url"] = create_resume_signed_url(user_id, pdf_path, 3600)

    return {"resume": saved_row}


@app.patch("/api/resumes/{resume_id}/activate")
def activate_resume_version(resume_id: str, user_id: str = Depends(get_current_user_id)):
    """Select a resume version as active and sync its plain extracted text to user_profiles."""
    supabase = get_supabase()
    target = (
        supabase.table("resumes")
        .select("*")
        .eq("id", resume_id)
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    if not target.data:
        raise HTTPException(status_code=404, detail="Resume version not found")

    row = target.data
    plain_text = (row.get("extracted_text") or "").strip()
    if not plain_text and row.get("latex_content"):
        plain_text = _strip_latex_to_text(row["latex_content"])

    supabase.table("resumes").update({"is_active": False}).eq("user_id", user_id).execute()
    updated = (
        supabase.table("resumes")
        .update(
            {
                "is_active": True,
                "extracted_text": plain_text,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        )
        .eq("id", resume_id)
        .eq("user_id", user_id)
        .execute()
    )

    if plain_text:
        supabase.table("user_profiles").update(
            {
                "resume_text": plain_text,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        ).eq("user_id", user_id).execute()

    return {"resume": updated.data[0]}


@app.delete("/api/resumes/{resume_id}")
def delete_resume_version(resume_id: str, user_id: str = Depends(get_current_user_id)):
    """Delete a resume version and remove its files from Supabase Storage."""
    supabase = get_supabase()
    target = (
        supabase.table("resumes")
        .select("pdf_storage_path, tex_storage_path")
        .eq("id", resume_id)
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    if not target.data:
        raise HTTPException(status_code=404, detail="Resume version not found")

    paths = [p for p in [target.data.get("pdf_storage_path"), target.data.get("tex_storage_path")] if p]
    if paths:
        delete_resume_objects(user_id, paths)

    supabase.table("resumes").delete().eq("id", resume_id).eq("user_id", user_id).execute()
    return {"deleted": True}


# --- Master Resume (RenderCV Formal ATS Workflow) ---
class MasterResumeSaveRequest(BaseModel):
    name: str = "Master Resume"
    theme: str = "engineeringresumes"
    data: StructuredResumeData


class RenderCVPreviewRequest(BaseModel):
    data: StructuredResumeData
    theme: str = "engineeringresumes"
    compact: bool = False


@app.get("/api/resumes/master")
def get_master_resume(user_id: str = Depends(get_current_user_id)):
    """Load structured Master Resume JSON (if saved), theme, signed PDF URL, and KB project entries."""
    supabase = get_supabase()
    master_data, theme, row, plain_text = load_master_resume_record(user_id)
    pdf_url = (
        create_resume_signed_url(user_id, row["pdf_storage_path"], 3600)
        if row and row.get("pdf_storage_path")
        else None
    )

    kb_projects = retrieve_kb_projects_tool.invoke(
        {"user_id": user_id, "job_query": "", "top_k": 15}
    )

    return {
        "has_master_cv": master_data is not None,
        "name": (row or {}).get("name") or "Master Resume",
        "theme": theme,
        "data": master_data.model_dump() if master_data else None,
        "pdf_url": pdf_url,
        "extracted_text": plain_text,
        "kb_projects": kb_projects,
    }


@app.put("/api/resumes/master")
def save_master_resume(
    payload: MasterResumeSaveRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Save structured Master Resume Form, compile formal RenderCV A4 PDF, upload to Storage, and set active."""
    supabase = get_supabase()
    theme = payload.theme if payload.theme in VALID_THEMES else "engineeringresumes"

    try:
        pdf_bytes, typst_src, pages = compile_rendercv_pdf(
            payload.data, theme=theme, compact=False, auto_fit_one_page=True
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"RenderCV build error: {exc}") from exc

    resume_id = str(uuid.uuid4())
    pdf_path = upload_resume_object(
        user_id, f"{user_id}/{resume_id}.pdf", pdf_bytes, "application/pdf"
    )
    typ_path = upload_resume_object(
        user_id,
        f"{user_id}/{resume_id}.typ",
        typst_src.encode("utf-8"),
        "text/plain; charset=utf-8",
    )

    plain_text = structured_cv_to_text(payload.data)
    serialized = serialize_master_cv(payload.data, theme=theme)

    supabase.table("resumes").update({"is_active": False}).eq("user_id", user_id).execute()

    insert_res = (
        supabase.table("resumes")
        .insert(
            {
                "id": resume_id,
                "user_id": user_id,
                "name": (payload.name or "Master Resume").strip()[:120],
                "pdf_storage_path": pdf_path,
                "tex_storage_path": typ_path,
                "latex_content": serialized,
                "extracted_text": plain_text,
                "is_active": True,
            }
        )
        .execute()
    )

    if plain_text:
        supabase.table("user_profiles").update(
            {
                "resume_text": plain_text,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            }
        ).eq("user_id", user_id).execute()

    saved_row = insert_res.data[0]
    saved_row["pdf_url"] = create_resume_signed_url(user_id, pdf_path, 3600)

    return {"resume": saved_row, "page_count": pages, "theme": theme}


@app.post("/api/resumes/render-preview")
def render_rendercv_preview(
    payload: RenderCVPreviewRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Compile structured Master Resume Form to formal RenderCV A4 PDF bytes in-process (<0.3s)."""
    theme = payload.theme if payload.theme in VALID_THEMES else "engineeringresumes"
    try:
        pdf_bytes, _typ, pages = compile_rendercv_pdf(
            payload.data, theme=theme, compact=payload.compact, auto_fit_one_page=True
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"RenderCV preview error: {exc}") from exc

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
    pdf_file: UploadFile | None = File(default=None),
    user_id: str = Depends(get_current_user_id),
):
    """Parse an uploaded PDF (or existing extracted resume text) into structured Form JSON using Groq + KB project URLs."""
    raw_text = ""
    if pdf_file is not None:
        raw_bytes = await pdf_file.read()
        if raw_bytes:
            raw_text = _extract_text_from_bytes(pdf_file.filename or "resume.pdf", raw_bytes).strip()

    if not raw_text:
        _master, _theme, _row, existing_text = load_master_resume_record(user_id)
        raw_text = existing_text

    if not raw_text.strip():
        raise HTTPException(
            status_code=400,
            detail="No resume text or PDF provided to extract from.",
        )

    try:
        parsed = parse_resume_to_master_data(user_id, raw_text)
        return {"data": parsed.model_dump()}
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Auto-fill failed: {exc}") from exc


@app.post("/api/resumes/kb-suggestions")
def get_kb_resume_builder_suggestions(
    payload: StructuredResumeData,
    user_id: str = Depends(get_current_user_id),
):
    """Suggest missing projects, skills, and bullet improvements grounded in the user's Knowledge Base."""
    try:
        return suggest_kb_resume_advice(user_id, payload)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"KB suggestion error: {exc}") from exc


# --- Encrypted Per-User BYOK API Keys ---
@app.get("/api/keys")
def read_user_api_keys(user_id: str = Depends(get_current_user_id)):
    """Return masked status of user's stored BYOK API keys and permanent digest schedule."""
    return get_user_keys_status(user_id)


@app.put("/api/keys")
def save_user_api_keys(
    payload: UserKeysUpdateRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Encrypt and store user's BYOK API keys in Supabase user_api_keys."""
    return upsert_user_keys(user_id, payload.model_dump())


class GroqModelsLookupRequest(BaseModel):
    groq_api_key: str | None = None


class UserKeyTestRequest(BaseModel):
    provider: str
    groq_api_key: str | None = None
    groq_model: str | None = None
    apify_api_token: str | None = None
    tavily_api_key: str | None = None
    voyage_api_key: str | None = None
    upstash_vector_rest_url: str | None = None
    upstash_vector_rest_token: str | None = None
    resend_api_key: str | None = None
    from_email: str | None = None
    test_to_email: str | None = None
    s3_endpoint_url: str | None = None
    s3_bucket: str | None = None
    s3_region: str | None = None
    s3_access_key_id: str | None = None
    s3_secret_access_key: str | None = None


@app.post("/api/keys/groq-models")
def list_groq_models_for_user(
    payload: GroqModelsLookupRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Validate a Groq API key and list available chat models with rate-limit guidance."""
    raw_key = (payload.groq_api_key or "").strip() or get_effective_keys(user_id).groq_api_key
    try:
        return fetch_available_groq_models(raw_key)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Failed to contact Groq API: {exc}") from exc


@app.post("/api/keys/test")
def verify_user_api_key(
    payload: UserKeyTestRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Run a live health check against the requested provider using entered or saved BYOK keys."""
    try:
        return test_provider_key(
            user_id=user_id,
            provider=payload.provider,
            overrides=payload.model_dump(),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.warning("Key verification error (%s): %s", payload.provider, exc)
        return {
            "ok": False,
            "provider": payload.provider,
            "message": f"Connection check failed: {exc}",
        }


@app.delete("/api/keys/{key_name}")
def remove_user_api_key(key_name: str, user_id: str = Depends(get_current_user_id)):
    """Clear a specific stored API key for the current user."""
    try:
        return clear_user_key(user_id, key_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

