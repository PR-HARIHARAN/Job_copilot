import asyncio
import io
import json
import logging
from datetime import datetime, timezone
from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.config import get_settings
from app.db import get_current_user_id, get_supabase
from app.graphs.daily_pipeline import daily_pipeline_graph
from app.graphs.job_chat import stream_job_chat
from app.services.embeddings import embed_document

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


class ChatRequest(BaseModel):
    job_match_id: str
    message: str
    custom_question: str | None = None


# --- Health ---
@app.get("/health")
def health_check():
    return {"status": "ok"}


# --- Cron & Pipeline ---
def _run_pipeline_for_profile(profile: dict) -> dict:
    result = daily_pipeline_graph.invoke(
        {
            "user_profile": profile,
            "search_plan": {},
            "search_queries": [],
            "search_urls": [],
            "extracted_jobs": [],
            "filtered_jobs": [],
            "analyzed_jobs": [],
            "email_status": "pending",
        }
    )
    return {
        "user_id": profile["user_id"],
        "jobs_found": len(result.get("analyzed_jobs") or []),
        "email_status": result.get("email_status", "unknown"),
    }


@app.post("/api/cron/daily-digest")
def run_daily_digest_cron(authorization: str | None = Header(default=None)):
    """Triggered daily by GitHub Actions with CRON_SECRET."""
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
    results = []
    for profile in profiles:
        try:
            results.append(_run_pipeline_for_profile(profile))
        except Exception as exc:
            logger.error("Pipeline failed for user %s: %s", profile.get("user_id"), exc)
            results.append({"user_id": profile.get("user_id"), "error": str(exc)})

    return {"processed": len(results), "results": results}


@app.post("/api/jobs/run-pipeline")
def trigger_user_pipeline(user_id: str = Depends(get_current_user_id)):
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
    return _run_pipeline_for_profile(profile_resp.data)


@app.post("/api/jobs/run-pipeline/stream")
async def stream_user_pipeline(user_id: str = Depends(get_current_user_id)):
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
    loop = asyncio.get_running_loop()
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    def emit(event: dict) -> None:
        loop.call_soon_threadsafe(queue.put_nowait, event)

    def run_sync() -> None:
        try:
            res = daily_pipeline_graph.invoke(
                {
                    "user_profile": profile,
                    "search_plan": {},
                    "search_queries": [],
                    "search_urls": [],
                    "extracted_jobs": [],
                    "filtered_jobs": [],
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

    loop.run_in_executor(None, run_sync)

    async def event_generator():
        while True:
            item = await queue.get()
            if item is None:
                break
            yield f"data: {json.dumps(item)}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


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
    return {
        "job": job_resp.data,
        "answers": answers_resp.data or [],
        "messages": chat_resp.data or [],
    }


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
    """Permanently delete a retrieved job match (cascades to answers and chat)."""
    supabase = get_supabase()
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


# --- Global Knowledge Base ---
@app.get("/api/kb")
def list_kb_items(user_id: str = Depends(get_current_user_id)):
    supabase = get_supabase()
    resp = (
        supabase.table("knowledge_base_items")
        .select("id, user_id, title, category, content, created_at, embedding")
        .eq("user_id", user_id)
        .order("created_at", desc=True)
        .execute()
    )
    items = []
    for row in resp.data or []:
        items.append(
            {
                "id": row["id"],
                "title": row["title"],
                "category": row["category"],
                "content": row["content"],
                "created_at": row["created_at"],
                "embedded": row.get("embedding") is not None,
            }
        )
    return {"items": items}


@app.post("/api/kb")
def create_kb_item(payload: KBItemCreate, user_id: str = Depends(get_current_user_id)):
    supabase = get_supabase()
    embedding = None
    try:
        embedding = embed_document(f"{payload.title}\n{payload.content}")
    except Exception as exc:
        logger.warning("Embedding failed during KB create: %s", exc)

    resp = (
        supabase.table("knowledge_base_items")
        .insert(
            {
                "user_id": user_id,
                "title": payload.title,
                "category": payload.category,
                "content": payload.content,
                "embedding": embedding,
            }
        )
        .execute()
    )
    row = resp.data[0]
    return {
        "item": {
            "id": row["id"],
            "title": row["title"],
            "category": row["category"],
            "content": row["content"],
            "created_at": row["created_at"],
            "embedded": row.get("embedding") is not None,
        }
    }


@app.put("/api/kb/{item_id}")
def update_kb_item(item_id: str, payload: KBItemUpdate, user_id: str = Depends(get_current_user_id)):
    supabase = get_supabase()
    existing_resp = (
        supabase.table("knowledge_base_items")
        .select("*")
        .eq("id", item_id)
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    if not existing_resp.data:
        raise HTTPException(status_code=404, detail="KB item not found")

    existing = existing_resp.data
    new_title = payload.title if payload.title is not None else existing["title"]
    new_category = payload.category if payload.category is not None else existing["category"]
    new_content = payload.content if payload.content is not None else existing["content"]

    embedding = existing.get("embedding")
    if payload.title is not None or payload.content is not None or embedding is None:
        try:
            embedding = embed_document(f"{new_title}\n{new_content}")
        except Exception as exc:
            logger.warning("Re-embedding failed during KB update: %s", exc)

    resp = (
        supabase.table("knowledge_base_items")
        .update(
            {
                "title": new_title,
                "category": new_category,
                "content": new_content,
                "embedding": embedding,
            }
        )
        .eq("id", item_id)
        .eq("user_id", user_id)
        .execute()
    )
    row = resp.data[0]
    return {
        "item": {
            "id": row["id"],
            "title": row["title"],
            "category": row["category"],
            "content": row["content"],
            "created_at": row["created_at"],
            "embedded": row.get("embedding") is not None,
        }
    }


@app.delete("/api/kb/{item_id}")
def delete_kb_item(item_id: str, user_id: str = Depends(get_current_user_id)):
    supabase = get_supabase()
    supabase.table("knowledge_base_items").delete().eq("id", item_id).eq("user_id", user_id).execute()
    return {"deleted": True}


@app.post("/api/kb/sync-embeddings")
def sync_kb_embeddings(user_id: str = Depends(get_current_user_id)):
    supabase = get_supabase()
    resp = (
        supabase.table("knowledge_base_items")
        .select("id, title, content, embedding")
        .eq("user_id", user_id)
        .execute()
    )
    synced = 0
    for row in resp.data or []:
        if row.get("embedding") is None:
            try:
                emb = embed_document(f"{row['title']}\n{row['content']}")
                supabase.table("knowledge_base_items").update({"embedding": emb}).eq("id", row["id"]).execute()
                synced += 1
            except Exception as exc:
                logger.warning("Failed to sync embedding for %s: %s", row["id"], exc)
    return {"synced": synced}


# --- Streaming LangGraph Job Chat ---
@app.post("/api/chat")
async def chat_with_job_copilot(
    payload: ChatRequest,
    user_id: str = Depends(get_current_user_id),
):
    """Stream a RAG-enabled LangGraph response for a specific job match."""

    async def event_generator():
        try:
            async for token in stream_job_chat(
                user_id=user_id,
                job_match_id=payload.job_match_id,
                user_message=payload.message,
                custom_question=payload.custom_question,
            ):
                yield f"data: {json.dumps({'token': token})}\n\n"
            yield f"data: {json.dumps({'done': True})}\n\n"
        except Exception as exc:
            logger.error("Chat streaming error: %s", exc)
            yield f"data: {json.dumps({'error': str(exc)})}\n\n"

    return StreamingResponse(event_generator(), media_type="text/event-stream")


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
