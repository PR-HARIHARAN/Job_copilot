import io
import logging
import re
import uuid
from typing import Callable, Literal, TypedDict
import httpx
from langchain_core.messages import HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from langchain_groq import ChatGroq
from langgraph.graph import END, StateGraph
from pydantic import BaseModel, Field
from pypdf import PdfReader

from app.db import get_supabase
from app.services.embeddings import embed_query
from app.services.user_keys import get_effective_keys
from app.services.vector_store import is_vector_configured, list_kb_vectors, query_kb_vectors

logger = logging.getLogger(__name__)


def _emit(config: RunnableConfig | None, event: dict) -> None:
    if not config:
        return
    cb: Callable[[dict], None] | None = config.get("configurable", {}).get("emit")
    if cb:
        cb(event)


def _strip_latex_to_text(latex: str) -> str:
    text = re.sub(r"(?<!\\)%.*", "", latex)
    text = re.sub(r"\\documentclass.*?\\begin\{document\}", "", text, flags=re.S)
    text = text.replace(r"\end{document}", "")
    text = re.sub(r"\\href\{[^}]*\}\{([^}]*)\}", r"\1", text)
    text = re.sub(r"\\(?:textbf|textit|emph|underline|small|large|Large|LARGE|Huge|scshape)\{([^}]*)\}", r"\1", text)
    text = re.sub(r"\\(?:section|subsection|subsubsection)\*?\{([^}]*)\}", r"\n\n\1\n", text)
    text = re.sub(r"\\item\b", "\n- ", text)
    text = re.sub(r"\\[a-zA-Z]+\*?(?:\[[^\]]*\])?", " ", text)
    text = text.replace("{", "").replace("}", "")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


class ResumeSuggestionsOutput(BaseModel):
    suggestions: list[str] = Field(
        description="3-5 concrete Skills-section additions (including adjacent learnable technologies) grounded in the candidate's background. Plain text only, no asterisks or bullets."
    )
    low_weight_skills: list[str] = Field(
        description="Up to 6 skills currently in the candidate's Skills section that add the least weightage for this specific role and can be safely removed to keep the resume 1 A4 page."
    )


class GroundednessVerdict(BaseModel):
    verdict: Literal["pass", "fail"] = Field(
        description="'pass' if all edited/added resume claims are grounded in the candidate's KB or existing resumes; 'fail' if anything was fabricated."
    )
    critique: str = Field(
        description="Specific feedback on any ungrounded claims, or confirmation that all edits are grounded."
    )


class TailorState(TypedDict):
    user_id: str
    job_match_id: str
    skills_to_add: list[str]
    skills_to_remove: list[str]
    job_match: dict
    base_latex: str
    grounding_context: str
    suggestions: list[str]
    tailored_latex: str
    grounded_score: str
    critique: str
    a4_fit: bool
    page_count: int
    pdf_bytes: bytes | None
    revision_count: int
    saved_resume: dict


def _load_grounding_bundle(user_id: str, job_match_id: str) -> tuple[dict, str, str]:
    """Load job_match, base LaTeX, and combined grounding context from all resumes + Global KB."""
    supabase = get_supabase()
    keys = get_effective_keys(user_id)

    job_resp = (
        supabase.table("job_matches")
        .select("*")
        .eq("id", job_match_id)
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    job = job_resp.data or {}

    profile_resp = (
        supabase.table("user_profiles")
        .select("resume_text")
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    profile_resume = (profile_resp.data or {}).get("resume_text", "")

    resumes_resp = (
        supabase.table("resumes")
        .select("id, name, latex_content, extracted_text, is_active")
        .eq("user_id", user_id)
        .order("is_active", desc=True)
        .order("created_at", desc=True)
        .execute()
    )
    resume_rows = resumes_resp.data or []

    base_latex = ""
    resume_texts: list[str] = []
    if profile_resume:
        resume_texts.append(f"[Active Profile Resume]\n{profile_resume}")

    for row in resume_rows:
        if not base_latex and (row.get("latex_content") or "").strip():
            base_latex = row["latex_content"]
        if (row.get("extracted_text") or "").strip():
            resume_texts.append(f"[Saved Resume: {row['name']}]\n{row['extracted_text']}")

    kb_chunks_text = ""
    try:
        if is_vector_configured(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token):
            kb_rows: list[dict] = []
            if keys.voyage_api_key and job.get("jd_markdown"):
                q_emb = embed_query(job["jd_markdown"][:4000], api_key=keys.voyage_api_key)
                kb_rows = query_kb_vectors(
                    url=keys.upstash_vector_rest_url,
                    token=keys.upstash_vector_rest_token,
                    user_id=user_id,
                    query_vector=q_emb,
                    top_k=5,
                )
            if not kb_rows:
                kb_rows = list_kb_vectors(
                    keys.upstash_vector_rest_url,
                    keys.upstash_vector_rest_token,
                    user_id,
                )[:8]
            if kb_rows:
                kb_chunks_text = "\n\n".join(
                    f"[{c['category'].upper()}] {c['title']}: {c['content']}"
                    for c in kb_rows
                )
    except Exception as exc:
        logger.warning("KB lookup failed in resume_tailor: %s", exc)

    grounding_context = (
        "### CANDIDATE SAVED RESUMES\n"
        + ("\n\n".join(resume_texts) or "No resume text found.")
        + "\n\n### CANDIDATE GLOBAL KNOWLEDGE BASE\n"
        + (kb_chunks_text or "No KB stories found.")
    )
    return job, base_latex, grounding_context


def generate_resume_suggestions(user_id: str, job_match_id: str) -> dict:
    """Generate and cache Skills-section additions + low-weight skills that can be removed for 1-page A4 fit."""
    keys = get_effective_keys(user_id)
    supabase = get_supabase()
    job, _base_latex, grounding_context = _load_grounding_bundle(user_id, job_match_id)

    if not job:
        return {"suggestions": [], "low_weight_skills": []}

    cached = job.get("resume_suggestions")
    if isinstance(cached, dict) and cached.get("suggestions"):
        return {
            "suggestions": cached.get("suggestions", []),
            "low_weight_skills": cached.get("low_weight_skills", []),
        }

    if not keys.groq_api_key:
        return {"suggestions": [], "low_weight_skills": []}

    llm = ChatGroq(
        api_key=keys.groq_api_key,
        model="openai/gpt-oss-20b",
        temperature=0.2,
    ).with_structured_output(ResumeSuggestionsOutput, method="json_schema")

    missing_kw = ", ".join(job.get("missing_keywords") or [])
    res: ResumeSuggestionsOutput = llm.invoke(
        [
            SystemMessage(
                content=(
                    "You are a senior technical resume coach. Do NOT suggest rewriting Experience, Education, "
                    "Achievements, or Project bullets. ONLY suggest:\n"
                    "1) Missing ATS keywords (or adjacent/learnable technologies closely related to their stack) to add to the Skills section.\n"
                    "2) Up to 6 low-weightage skills currently in their Skills section that don't help for this specific role and can be removed to guarantee a 1-page A4 fit.\n"
                    "Return plain text strings without markdown asterisks (*) or leading bullet symbols."
                )
            ),
            HumanMessage(
                content=(
                    f"Target Role: {job.get('title')} at {job.get('company')}\n"
                    f"Missing ATS Keywords: {missing_kw}\n\n"
                    f"{grounding_context[:7000]}"
                )
            ),
        ]
    )

    suggestions = [re.sub(r"^[•\-\*]\s*", "", s).replace("*", "").strip() for s in res.suggestions[:5]]
    low_weight = [s.strip() for s in res.low_weight_skills[:6] if s.strip()]
    payload = {"suggestions": suggestions, "low_weight_skills": low_weight}
    try:
        supabase.table("job_matches").update({"resume_suggestions": payload}).eq(
            "id", job_match_id
        ).eq("user_id", user_id).execute()
    except Exception as exc:
        logger.warning("Could not cache resume_suggestions: %s", exc)

    return payload


def retrieve_grounding_context_node(state: TailorState, config: RunnableConfig) -> dict:
    """Node 1: Retrieve job details, all user resumes, base LaTeX, and Global KB."""
    _emit(config, {
        "step": "retrieve",
        "status": "thinking",
        "message": "Loading all saved resumes, base LaTeX template, and Global Knowledge Base...",
    })
    job, base_latex, grounding_context = _load_grounding_bundle(
        state["user_id"], state["job_match_id"]
    )
    if not base_latex.strip():
        raise ValueError(
            "No LaTeX (.tex) resume found. Please save a LaTeX template in /resume -> Overleaf LaTeX Studio first."
        )

    raw_cached = job.get("resume_suggestions")
    if isinstance(raw_cached, dict) and raw_cached.get("suggestions"):
        suggestions = raw_cached.get("suggestions", [])
    elif isinstance(raw_cached, list) and raw_cached:
        suggestions = raw_cached
    else:
        suggestions = generate_resume_suggestions(state["user_id"], state["job_match_id"]).get("suggestions", [])

    add_count = len(state.get("skills_to_add") or [])
    rem_count = len(state.get("skills_to_remove") or [])
    _emit(config, {
        "step": "retrieve",
        "status": "done",
        "message": f"Loaded grounding context ({add_count} skill(s) selected to add, {rem_count} to remove).",
    })
    return {
        "job_match": job,
        "base_latex": base_latex,
        "grounding_context": grounding_context,
        "suggestions": suggestions,
        "revision_count": 0,
    }


def edit_latex_resume_node(state: TailorState, config: RunnableConfig) -> dict:
    """Node 2: Edit the LaTeX resume grounded in KB + saved resumes, addressing any prior critique."""
    keys = get_effective_keys(state["user_id"])
    rev = state.get("revision_count", 0) + 1
    critique = state.get("critique", "")
    job = state["job_match"]

    _emit(config, {
        "step": "edit",
        "status": "thinking",
        "message": (
            f"Revision {rev}: Tailoring LaTeX resume for {job.get('company')} — {job.get('title')}"
            + (f" (fixing: {critique})" if critique else "...")
        ),
    })

    llm = ChatGroq(
        api_key=keys.groq_api_key,
        model="openai/gpt-oss-120b",
        temperature=0.2,
    )

    add_skills = state.get("skills_to_add") or []
    remove_skills = state.get("skills_to_remove") or []
    add_str = ", ".join(add_skills) or "None (do NOT add any new skills)"
    remove_str = ", ".join(remove_skills) or "None"

    prompt = (
        f"Target Role: {job.get('title')} at {job.get('company')}\n"
        f"Skills User Selected to ADD (ONLY add these): {add_str}\n"
        f"Skills User Selected to REMOVE (drop these from Skills section): {remove_str}\n\n"
        f"Previous Critique to Fix: {critique or 'None'}\n\n"
        f"### GROUNDING CONTEXT\n{state['grounding_context'][:7000]}\n\n"
        f"### ORIGINAL LATEX TEMPLATE (PRESERVE A4 GEOMETRY & STRUCTURE)\n"
        f"{state.get('tailored_latex') or state['base_latex']}"
    )

    resp = llm.invoke(
        [
            SystemMessage(
                content=(
                    "You are a precision LaTeX resume editor. Return ONLY valid LaTeX source code (no markdown fences).\n"
                    "STRICT RULES:\n"
                    "1) DO NOT modify, reword, or remove any text in Header, Education, Experience, Achievements, Open Source, or Projects sections. Keep them 100% verbatim.\n"
                    "2) DO NOT create any new \\section, \\subsection, or new category line in Skills.\n"
                    "3) Update ONLY the existing lines inside \\section*{Skills} / \\section{Skills} IN-PLACE:\n"
                    "   - Insert ONLY the skills listed under 'Skills User Selected to ADD' inline into the most relevant existing category line (e.g. Languages:, Backend & Systems:, AI Infrastructure:, Machine Learning:, Cloud & Infra:).\n"
                    "   - Remove the exact skills listed under 'Skills User Selected to REMOVE' from their existing lines.\n"
                    "   - Keep the total number of lines in the Skills section equal to or fewer than the original so it never spills to page 2.\n"
                    "4) Preserve A4 \\geometry and alignment. If a previous critique mentions >1 page overflow, shorten/merge Skills items in-place or slightly reduce \\geometry top/bottom margins by 0.04in and itemsep to 0.5pt so the compiled PDF fits strictly on 1 A4 page."
                )
            ),
            HumanMessage(content=prompt),
        ]
    )

    tailored = str(resp.content).strip()
    tailored = re.sub(r"^```(?:latex|tex)?\s*", "", tailored)
    tailored = re.sub(r"\s*```$", "", tailored)

    _emit(config, {
        "step": "edit",
        "status": "done",
        "message": f"Generated LaTeX revision {rev}.",
    })
    return {"tailored_latex": tailored, "revision_count": rev}


def groundedness_verifier_node(state: TailorState, config: RunnableConfig) -> dict:
    """Node 3: LLM-as-a-judge checks every edited bullet against KB + saved resumes."""
    keys = get_effective_keys(state["user_id"])
    _emit(config, {
        "step": "verify_groundedness",
        "status": "thinking",
        "message": "Verifying all resume edits are strictly grounded in your Knowledge Base & saved resumes...",
    })

    llm = ChatGroq(
        api_key=keys.groq_api_key,
        model="openai/gpt-oss-20b",
        temperature=0,
    ).with_structured_output(GroundednessVerdict, method="json_schema")

    plain_tailored = _strip_latex_to_text(state["tailored_latex"])
    verdict: GroundednessVerdict = llm.invoke(
        [
            SystemMessage(
                content=(
                    "You are a pragmatic Groundedness Verifier. Compare the Tailored Resume against the Grounding Context "
                    "(saved resumes + Knowledge Base).\n"
                    "- ALLOW adjacent, similar, or easily learnable technologies in the Skills section (for example: "
                    "if they know PyTorch/Scikit-Learn, TensorFlow/Keras is 'pass'; if they know FastAPI, Flask/GraphQL is 'pass'; "
                    "if they know LangGraph/LLMs, Prompt Engineering/Model Evaluation is 'pass').\n"
                    "- Only return 'fail' if Experience/Projects/Education were rewritten or a completely fabricated company/degree was added."
                )
            ),
            HumanMessage(
                content=f"### GROUNDING CONTEXT\n{state['grounding_context'][:6000]}\n\n### TAILORED RESUME\n{plain_tailored[:6000]}"
            ),
        ]
    )

    _emit(config, {
        "step": "verify_groundedness",
        "status": "done" if verdict.verdict == "pass" else "warning",
        "message": f"Groundedness {verdict.verdict.upper()}: {verdict.critique}",
    })
    return {"grounded_score": verdict.verdict, "critique": verdict.critique}


def compile_and_check_a4_node(state: TailorState, config: RunnableConfig) -> dict:
    """Node 4: Compile LaTeX via pdflatex and verify strict 1-page A4 fit using pypdf."""
    _emit(config, {
        "step": "compile_a4",
        "status": "thinking",
        "message": "Compiling LaTeX with pdflatex and verifying strict 1-page A4 fit...",
    })

    try:
        resp = httpx.post(
            "https://latex.ytotech.com/builds/sync",
            json={"compiler": "pdflatex", "resources": [{"main": True, "content": state["tailored_latex"]}]},
            timeout=60.0,
        )
    except Exception as exc:
        return {
            "a4_fit": False,
            "page_count": 0,
            "pdf_bytes": None,
            "critique": f"LaTeX compiler network error: {exc}",
        }

    if not resp.is_success:
        err_text = resp.text[:400]
        _emit(config, {
            "step": "compile_a4",
            "status": "warning",
            "message": f"LaTeX syntax issue; routing back to editor to fix.",
        })
        return {
            "a4_fit": False,
            "page_count": 0,
            "pdf_bytes": None,
            "critique": f"Fix LaTeX compile error: {err_text}",
        }

    pdf_bytes = resp.content
    reader = PdfReader(io.BytesIO(pdf_bytes))
    pages = len(reader.pages)
    fits = pages == 1

    _emit(config, {
        "step": "compile_a4",
        "status": "done" if fits else "warning",
        "message": (
            "A4 Check PASSED: Compiled PDF fits cleanly on 1 A4 page."
            if fits
            else f"A4 Check: Compiled PDF is {pages} pages; tightening to fit on 1 A4 page..."
        ),
    })

    return {
        "a4_fit": fits,
        "page_count": pages,
        "pdf_bytes": pdf_bytes,
        "critique": "" if fits else f"Resume compiled to {pages} pages. Tighten bullet wording slightly so it fits on 1 A4 page.",
    }


def store_and_map_resume_node(state: TailorState, config: RunnableConfig) -> dict:
    """Node 5: Store tailored .tex & .pdf in Supabase Storage and map to this job_match_id."""
    supabase = get_supabase()
    user_id = state["user_id"]
    job_match_id = state["job_match_id"]
    job = state["job_match"]

    _emit(config, {
        "step": "store",
        "status": "thinking",
        "message": "Saving tailored A4 PDF & LaTeX to Supabase Storage and mapping to this job session...",
    })

    resume_id = str(uuid.uuid4())
    tex_path = f"{user_id}/{resume_id}.tex"
    pdf_path: str | None = None

    try:
        supabase.storage.from_("resumes").upload(
            tex_path, state["tailored_latex"].encode("utf-8"), {"content-type": "application/x-tex"}
        )
    except Exception as exc:
        logger.warning("Storage .tex upload failed: %s", exc)
        tex_path = None

    pdf_bytes = state.get("pdf_bytes")
    if pdf_bytes:
        pdf_path = f"{user_id}/{resume_id}.pdf"
        try:
            supabase.storage.from_("resumes").upload(
                pdf_path, pdf_bytes, {"content-type": "application/pdf"}
            )
        except Exception as exc:
            logger.warning("Storage .pdf upload failed: %s", exc)
            pdf_path = None

    extracted_text = _strip_latex_to_text(state["tailored_latex"])
    version_name = f"{job.get('company', 'Job')} — {job.get('title', 'Tailored')}"

    saved_res = (
        supabase.table("resumes")
        .insert(
            {
                "id": resume_id,
                "user_id": user_id,
                "job_match_id": job_match_id,
                "name": version_name[:120],
                "pdf_storage_path": pdf_path,
                "tex_storage_path": tex_path,
                "latex_content": state["tailored_latex"],
                "extracted_text": extracted_text,
                "is_active": False,
            }
        )
        .execute()
    )

    row = saved_res.data[0]
    row["pdf_url"] = None
    if pdf_path:
        try:
            signed = supabase.storage.from_("resumes").create_signed_url(pdf_path, 3600)
            row["pdf_url"] = signed.get("signedURL") or signed.get("signedUrl")
        except Exception as exc:
            logger.warning("Signed URL error: %s", exc)

    _emit(config, {
        "step": "store",
        "status": "done",
        "message": f"Saved '{version_name}' ({state.get('page_count', 1)} A4 page) and mapped to this job!",
    })
    return {"saved_resume": row}


def _route_groundedness(state: TailorState) -> str:
    if state.get("revision_count", 0) >= 2:
        return "compile"
    return "compile" if state.get("grounded_score") == "pass" else "revise"


def _route_a4_fit(state: TailorState) -> str:
    if state.get("a4_fit") or state.get("revision_count", 0) >= 3:
        return "store"
    return "revise"


def build_resume_tailor_graph():
    graph = StateGraph(TailorState)
    graph.add_node("retrieve", retrieve_grounding_context_node)
    graph.add_node("edit", edit_latex_resume_node)
    graph.add_node("verify_groundedness", groundedness_verifier_node)
    graph.add_node("compile_a4", compile_and_check_a4_node)
    graph.add_node("store", store_and_map_resume_node)

    graph.set_entry_point("retrieve")
    graph.add_edge("retrieve", "edit")
    graph.add_edge("edit", "verify_groundedness")
    graph.add_conditional_edges(
        "verify_groundedness",
        _route_groundedness,
        {"revise": "edit", "compile": "compile_a4"},
    )
    graph.add_conditional_edges(
        "compile_a4",
        _route_a4_fit,
        {"revise": "edit", "store": "store"},
    )
    graph.add_edge("store", END)
    return graph.compile()


resume_tailor_graph = build_resume_tailor_graph()
