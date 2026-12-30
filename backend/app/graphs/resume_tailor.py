import json
import logging
import re
import uuid
from typing import Callable, Literal, NotRequired, TypedDict
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import tool
from langchain_groq import ChatGroq
from app.services.llm_throttle import reserve_prompt, acquire_groq_tpm_slot
from langgraph.graph import END, StateGraph
from pydantic import BaseModel, Field, ValidationError

from app.db import get_supabase
from app.services.embeddings import embed_query
from app.services.object_storage import (
    create_resume_signed_url,
    delete_resume_objects,
    upload_resume_object,
)
from app.services.rendercv_builder import (
    CleanSchemaModel,
    StructuredProject,
    StructuredResumeData,
    StructuredSkillRow,
    SupportedTheme,
    VALID_THEMES,
    compile_rendercv_pdf,
    extract_github_url,
    order_achievements_opensource_first,
    parse_master_cv,
    serialize_master_cv,
    structured_cv_to_text,
)
from app.services.user_keys import get_effective_keys
from app.services.vector_store import is_vector_configured, list_kb_vectors, query_kb_vectors

logger = logging.getLogger(__name__)


def _emit(config: RunnableConfig | None, event: dict) -> None:
    if not config:
        return
    cb: Callable[[dict], None] | None = config.get("configurable", {}).get("emit")
    if cb:
        cb(event)


def _strip_latex_to_text(source: str) -> str:
    text = re.sub(r"(?<!\\)%.*", "", source)
    text = re.sub(r"\\documentclass.*?\\begin\{document\}", "", text, flags=re.S)
    text = text.replace(r"\end{document}", "")
    text = re.sub(r"\\href\{[^}]*\}\{([^}]*)\}", r"\1", text)
    text = re.sub(
        r"\\(?:textbf|textit|emph|underline|small|large|Large|LARGE|Huge|scshape)\{([^}]*)\}",
        r"\1",
        text,
    )
    text = re.sub(r"\\(?:section|subsection|subsubsection)\*?\{([^}]*)\}", r"\n\n\1\n", text)
    text = re.sub(r"\\item\b", "\n- ", text)
    text = re.sub(r"\\[a-zA-Z]+\*?(?:\[[^\]]*\])?", " ", text)
    text = text.replace("{", "").replace("}", "")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _invoke_json(
    llm: ChatGroq,
    schema_cls: type[BaseModel],
    messages: list,
    config: RunnableConfig | None = None,
    step_name: str = "edit",
    max_retries: int = 2,
) -> BaseModel:
    """Invoke Groq in json_mode with agentic self-repair when schema validation fails."""
    json_llm = llm.bind(response_format={"type": "json_object"})
    conv = list(messages)

    for attempt in range(max_retries + 1):
        if isinstance(llm.model_name, str):
            reserve_prompt(llm.groq_api_key.get_secret_value(), llm.model_name, conv)
        resp = json_llm.invoke(conv)
        raw = str(resp.content).strip()
        raw_clean = re.sub(r"^```(?:json)?\s*", "", raw)
        raw_clean = re.sub(r"\s*```$", "", raw_clean)
        try:
            data = json.loads(raw_clean)
            return schema_cls.model_validate(data)
        except (ValidationError, json.JSONDecodeError, ValueError) as exc:
            if attempt >= max_retries:
                raise
            logger.warning(
                "Resume Builder self-repairing %s output (attempt %d/%d): %s",
                schema_cls.__name__,
                attempt + 1,
                max_retries,
                exc,
            )
            _emit(config, {
                "step": step_name,
                "status": "thinking",
                "message": f"Agent detected JSON/schema mismatch ({schema_cls.__name__}); self-correcting (retry {attempt + 1}/{max_retries})...",
            })
            conv.append(AIMessage(content=raw[:4000]))
            conv.append(
                HumanMessage(
                    content=(
                        f"Your previous JSON failed Pydantic validation:\n{exc}\n\n"
                        "Fix ALL validation errors (make sure `tech_stack`, `github_url`, `live_url`, `details` are strings, not arrays/objects, and arrays are valid lists). Return ONLY valid JSON."
                    )
                )
            )
    raise RuntimeError("Unreachable self-repair exit")


class TailoredDeltaOutput(CleanSchemaModel):
    """Tailored delta merged onto Master Resume without regenerating Header/Education/Experience."""

    headline: str = Field(
        default="",
        description="Updated concise target headline (or keep candidate's master headline).",
    )
    projects: list[StructuredProject] = Field(
        default_factory=list,
        description="Top 2-3 JD-relevant projects selected from Knowledge Base Projects (or Master Resume), with github_url, concise tech_stack, and 2-3 quantified bullets."
    )
    skills: list[StructuredSkillRow] = Field(
        default_factory=list,
        description="Updated skill rows reflecting selected additions, project tech stack, and removals."
    )


class ResumeSuggestionsOutput(BaseModel):
    suggestions: list[str] = Field(
        description="3-5 concrete Skills-section additions grounded in the candidate's background. Plain text only, no asterisks or bullets."
    )
    low_weight_skills: list[str] = Field(
        description="Up to 6 low-weight skills currently in Skills that can be safely removed for 1-page A4 fit."
    )


class GroundednessVerdict(BaseModel):
    verdict: Literal["pass", "fail"] = Field(
        description="'pass' if Header/Education/Experience match Master Resume and Projects come strictly from Knowledge Base or Master Resume; 'fail' if anything was fabricated."
    )
    critique: str = Field(
        description="Specific feedback on any ungrounded claims, or confirmation that all edits are grounded."
    )


class KBBuilderAdviceOutput(CleanSchemaModel):
    skills_to_add: list[str] = Field(
        default_factory=list,
        description="Skills evident in the candidate's Knowledge Base projects/stories missing from their current Resume Form.",
    )
    bullet_improvements: list[str] = Field(
        default_factory=list,
        description="3-5 specific, actionable resume improvement suggestions referencing concrete projects or metrics from the KB.",
    )
    recommended_projects: list[StructuredProject] = Field(
        default_factory=list,
        description="Up to 4 structured project cards converted cleanly from Knowledge Base project entries with exact github_url, tech_stack, and metric bullets.",
    )


class TailorState(TypedDict):
    user_id: str
    job_match_id: str
    run_id: NotRequired[str]
    theme: SupportedTheme
    skills_to_add: list[str]
    skills_to_remove: list[str]
    job_match: dict
    master_cv: dict | None
    base_resume_text: str
    kb_projects: list[dict]
    grounding_context: str
    suggestions: list[str]
    structured_cv: dict
    pdf_bytes: bytes | None
    typst_source: str
    grounded_score: str
    critique: str
    a4_fit: bool
    page_count: int
    revision_count: int
    saved_resume: dict


@tool
def retrieve_kb_projects_tool(user_id: str, job_query: str, top_k: int = 5) -> list[dict]:
    """Retrieve ONLY `project` category entries from the user's Upstash Vector Knowledge Base matching the target JD."""
    keys = get_effective_keys(user_id)
    if not is_vector_configured(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token):
        return []

    projects: list[dict] = []
    if keys.voyage_api_key and job_query.strip():
        try:
            q_emb = embed_query(job_query[:4000], api_key=keys.voyage_api_key)
            projects = query_kb_vectors(
                url=keys.upstash_vector_rest_url,
                token=keys.upstash_vector_rest_token,
                user_id=user_id,
                query_vector=q_emb,
                top_k=top_k,
                category_filter="project",
            )
        except Exception as exc:
            logger.warning("Semantic project retrieval failed: %s", exc)

    if not projects:
        try:
            projects = list_kb_vectors(
                url=keys.upstash_vector_rest_url,
                token=keys.upstash_vector_rest_token,
                user_id=user_id,
                category_filter="project",
            )[:top_k]
        except Exception as exc:
            logger.warning("Upstash project listing failed: %s", exc)

    # Seamless fallback if user still has unmigrated legacy project rows in Supabase
    if not projects:
        try:
            supabase = get_supabase()
            legacy_resp = (
                supabase.table("knowledge_base_items")
                .select("id, title, category, content")
                .eq("user_id", user_id)
                .eq("category", "project")
                .order("created_at", desc=True)
                .limit(top_k)
                .execute()
            )
            projects = legacy_resp.data or []
        except Exception as exc:
            logger.warning("Legacy KB project lookup skipped: %s", exc)

    enriched: list[dict] = []
    for p in projects:
        if p.get("category") == "project":
            enriched.append({**p, "github_url": extract_github_url(p.get("content", ""))})
    return enriched


@tool
def render_rendercv_pdf_tool(
    structured_cv: dict,
    theme: SupportedTheme = "engineeringresumes",
    compact: bool = False,
) -> dict:
    """Validate structured CV data with RenderCV, compile the formal Typst theme to A4 PDF, and check exact page count."""
    parsed = StructuredResumeData.model_validate(structured_cv)
    pdf_bytes, typst_src, pages = compile_rendercv_pdf(
        parsed, theme=theme, compact=compact, auto_fit_one_page=True
    )
    return {
        "page_count": pages,
        "a4_fit": pages == 1,
        "pdf_bytes": pdf_bytes,
        "typst_source": typst_src,
        "plain_text": structured_cv_to_text(parsed),
    }


def load_master_resume_record(user_id: str) -> tuple[StructuredResumeData | None, SupportedTheme, dict | None, str]:
    """Load the user's saved Master Resume JSON + theme (or extracted plain text fallback)."""
    supabase = get_supabase()
    resumes_resp = (
        supabase.table("resumes")
        .select("*")
        .eq("user_id", user_id)
        .order("is_active", desc=True)
        .order("created_at", desc=True)
        .limit(10)
        .execute()
    )
    rows = resumes_resp.data or []
    non_tailored = [r for r in rows if not r.get("job_match_id")]
    candidates = non_tailored or rows

    # Prefer a master row carrying structured RenderCV JSON
    for row in candidates:
        parsed_tuple = parse_master_cv(row.get("latex_content"))
        if parsed_tuple is not None:
            data, theme = parsed_tuple
            return data, theme, row, structured_cv_to_text(data)

    primary = next((r for r in candidates if r.get("is_active")), candidates[0] if candidates else None)
    plain = ""
    if primary:
        plain = (primary.get("extracted_text") or "").strip()
        if not plain and (primary.get("latex_content") or "").strip():
            plain = _strip_latex_to_text(primary["latex_content"])

    if not plain:
        prof = (
            supabase.table("user_profiles")
            .select("resume_text")
            .eq("user_id", user_id)
            .maybe_single()
            .execute()
        )
        plain = ((prof.data or {}).get("resume_text") or "").strip()

    return None, "engineeringresumes", primary, plain


def _has_evidence(term: str, source: str) -> bool:
    term = " ".join(term.split()).casefold()
    return bool(term and re.search(r"(?<![\w+#])" + re.escape(term) + r"(?![\w+#])",
                                  " ".join(source.split()).casefold()))


def _unsupported_claims(cv: StructuredResumeData, source: str) -> list[str]:
    # Check all rows, including content outside the model's prompt window.
    stacks = [row.details for row in cv.skills] + [p.tech_stack for p in cv.projects]
    claims = [skill.strip() for stack in stacks for skill in re.split(r"[,;|]", stack) if skill.strip()]
    claims.extend(re.findall(r"(?<![\d.])\d+(?:\.\d+)?(?:%|[x×]|ms\b)", structured_cv_to_text(cv)))
    return [claim for claim in dict.fromkeys(claims) if not _has_evidence(claim, source)]


def _load_grounding_bundle(user_id: str, job_match_id: str) -> tuple[dict, StructuredResumeData | None, SupportedTheme, str, list[dict], str]:
    """Load job_match, Master Resume JSON/text, and ONLY project entries from Upstash Knowledge Base."""
    supabase = get_supabase()
    job_resp = (
        supabase.table("job_matches")
        .select("*")
        .eq("id", job_match_id)
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    job = job_resp.data or {}

    master_data, master_theme, _row, base_resume_text = load_master_resume_record(user_id)

    jd_query = (
        f"{job.get('title', '')} at {job.get('company', '')}. "
        f"Missing keywords: {', '.join(job.get('missing_keywords') or [])}.\n"
        f"{(job.get('jd_markdown') or '')[:2500]}"
    )
    kb_projects = retrieve_kb_projects_tool.invoke(
        {"user_id": user_id, "job_query": jd_query, "top_k": 5}
    )

    projects_text = (
        "\n\n".join(
            f"[KB PROJECT: {p.get('title', 'Untitled')}] (GitHub: {p.get('github_url') or 'N/A'})\n{p.get('content', '')}"
            for p in kb_projects
        )
        or "No Knowledge Base projects stored yet."
    )

    grounding_context = (
        f"### CANDIDATE MASTER RESUME\n{base_resume_text or 'No resume text found.'}\n\n"
        f"### CANDIDATE KNOWLEDGE BASE PROJECTS (PROJECTS ONLY)\n{projects_text}"
    )
    return job, master_data, master_theme, base_resume_text, kb_projects, grounding_context


def generate_resume_suggestions(user_id: str, job_match_id: str) -> dict:
    """Generate and cache Skills-section additions + low-weight skills that can be removed for 1-page A4 fit."""
    keys = get_effective_keys(user_id)
    supabase = get_supabase()
    job, _master_data, _theme, _base_text, _kb_projs, grounding_context = _load_grounding_bundle(
        user_id, job_match_id
    )

    if not job:
        return {"suggestions": [], "low_weight_skills": []}

    cached = job.get("resume_suggestions")
    if isinstance(cached, dict) and cached.get("suggestions"):
        return {
            "suggestions": [s for s in cached["suggestions"] if isinstance(s, str) and _has_evidence(s, grounding_context)],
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
    acquire_groq_tpm_slot(keys.groq_api_key, "openai/gpt-oss-20b", 2500, max_wait_seconds=60.5)
    res: ResumeSuggestionsOutput = llm.invoke(
        [
            SystemMessage(
                content=(
                    "You are a FAANG technical resume coach. Do NOT suggest fabricating experience or degrees. "
                    "Given the candidate's Master Resume and Knowledge Base Projects:\n"
                    "1) Suggest 3-5 missing ATS keywords (copied from their resume or project evidence, one skill per entry) to add to Skills.\n"
                    "2) Suggest up to 6 low-weight skills currently in their Skills section that don't help for this specific role and can be removed to keep a crisp 1-page FAANG A4 fit.\n"
                    "Return plain text strings without markdown asterisks (*) or bullets."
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
    suggestions = [s for s in suggestions if _has_evidence(s, grounding_context)]
    payload = {"suggestions": suggestions, "low_weight_skills": low_weight}
    try:
        supabase.table("job_matches").update({"resume_suggestions": payload}).eq(
            "id", job_match_id
        ).eq("user_id", user_id).execute()
    except Exception as exc:
        logger.warning("Could not cache resume_suggestions: %s", exc)

    return payload


def parse_resume_to_master_data(user_id: str, raw_resume_text: str) -> StructuredResumeData:
    """Parse uploaded PDF/extracted resume text + KB project URLs into Master StructuredResumeData."""
    if len(raw_resume_text) > 24_000:
        raise ValueError("This resume is too long to import in one pass. Upload a shorter copy.")
    keys = get_effective_keys(user_id)
    if not keys.groq_api_key:
        raise RuntimeError("Groq API key is required to auto-fill Master Resume from PDF.")

    kb_projects = retrieve_kb_projects_tool.invoke(
        {"user_id": user_id, "job_query": raw_resume_text[:1500] or "software ai projects", "top_k": 8}
    )
    kb_links_hint = "\n".join(
        f"- {p.get('title')}: github_url={p.get('github_url') or 'none'}"
        for p in kb_projects
    )

    llm = ChatGroq(
        api_key=keys.groq_api_key,
        model=keys.groq_model or "openai/gpt-oss-120b",
        temperature=0.05,
    )

    schema_prompt = (
        "Extract the candidate's resume verbatim into a JSON object matching StructuredResumeData:\n"
        "- name, headline, location, email, phone, website, github_username (handle only), linkedin_username (handle only), extra_links (array of URLs)\n"
        "- education: [{institution, area, degree, date, location, highlights}]\n"
        "- experience: [{company, position, date, location, highlights}]\n"
        "- projects: [{name, github_url, live_url, tech_stack, date, summary, highlights}]\n"
        "- achievements_and_opensource: [string] (put any Open Source contribution FIRST, followed by achievements & certifications)\n"
        "- skills: [{label, details}]\n"
        "RULES: Separate project `tech_stack` (comma-separated) from `name` and put any matching GitHub URL from the resume or Knowledge Base hints into `github_url`. Combine Open Source Contributions and Achievements & Certifications into `achievements_and_opensource` with Open Source contribution first. NEVER fabricate entries. Return ONLY JSON."
    )

    expected_sections = {
        field: label for field, label, headings in (
            ("education", "Education", r"education"),
            ("experience", "Experience", r"(?:work |professional )?experience"),
            ("projects", "Projects", r"(?:selected )?projects"),
            ("skills", "Skills", r"(?:technical )?skills"),
            ("achievements_and_opensource", "Achievements and Open Source",
             r"achievements(?: and certifications)?|certifications|open[ -]source contributions"),
        )
        if re.search(rf"^\s*(?:{headings})\s*:?\s*$", raw_resume_text, re.IGNORECASE | re.MULTILINE)
    }
    messages = [
        SystemMessage(content=schema_prompt),
        HumanMessage(content=f"Knowledge Base GitHub URL Hints:\n{kb_links_hint or 'None'}\n\n"
                             f"Resume Content:\n{raw_resume_text}"),
    ]
    parsed = _invoke_json(llm, StructuredResumeData, messages)
    missing = [label for field, label in expected_sections.items() if not getattr(parsed, field)]
    if missing:
        correction = "These sections appear in the source and must be extracted: " + ", ".join(missing)
        parsed = _invoke_json(llm, StructuredResumeData, [*messages, HumanMessage(content=correction)])
        missing = [label for field, label in expected_sections.items() if not getattr(parsed, field)]
        if missing:
            raise ValueError("The resume import was incomplete. Could not extract: " + ", ".join(missing) + ".")
    parsed.achievements_and_opensource = order_achievements_opensource_first(
        parsed.achievements_and_opensource
    )
    return parsed


def suggest_kb_resume_advice(user_id: str, master_data: StructuredResumeData) -> dict:
    """Analyze Master Resume Form against Upstash Knowledge Base (Projects & Stories) to suggest upgrades."""
    keys = get_effective_keys(user_id)
    if not keys.groq_api_key:
        raise RuntimeError("Groq API key is required for Knowledge Base suggestions.")

    supabase = get_supabase()
    prof = (
        supabase.table("user_profiles")
        .select("target_roles")
        .eq("user_id", user_id)
        .maybe_single()
        .execute()
    )
    target_roles = (prof.data or {}).get("target_roles") or ["AI Engineer", "Software Engineer"]

    kb_items: list[dict] = []
    if is_vector_configured(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token):
        try:
            kb_items = list_kb_vectors(
                keys.upstash_vector_rest_url,
                keys.upstash_vector_rest_token,
                user_id,
            )
        except Exception as exc:
            logger.warning("KB fetch failed in suggest_kb_resume_advice: %s", exc)

    if not kb_items:
        try:
            legacy_resp = (
                supabase.table("knowledge_base_items")
                .select("id, title, category, content")
                .eq("user_id", user_id)
                .order("created_at", desc=True)
                .limit(12)
                .execute()
            )
            kb_items = legacy_resp.data or []
        except Exception as exc:
            logger.warning("Legacy KB fetch skipped in suggest_kb_resume_advice: %s", exc)

    if not kb_items:
        return {
            "skills_to_add": [],
            "bullet_improvements": ["Import your GitHub repos or add projects in /knowledge first so the assistant can recommend matching projects & metrics."],
            "recommended_projects": [],
        }

    kb_blob = "\n\n".join(
        f"[{it.get('category', 'project').upper()}] {it.get('title', '')} "
        f"(GitHub: {extract_github_url(it.get('content', '')) or 'N/A'})\n{it.get('content', '')[:800]}"
        for it in kb_items[:12]
    )

    llm = ChatGroq(
        api_key=keys.groq_api_key,
        model=keys.groq_model or "openai/gpt-oss-120b",
        temperature=0.2,
    )

    res: KBBuilderAdviceOutput = _invoke_json(
        llm,
        KBBuilderAdviceOutput,
        [
            SystemMessage(
                content=(
                    "You are a FAANG Resume Architect. Compare the candidate's current Master Resume against their Global Knowledge Base (especially Projects & GitHub links) "
                    "and return ONLY JSON with keys:\n"
                    "- skills_to_add: array of strings (skills present in KB projects/stories missing from Resume Skills)\n"
                    "- bullet_improvements: array of 3-5 concrete suggestions to improve the resume using real KB metrics\n"
                    "- recommended_projects: array of up to 4 project objects {name, github_url, live_url, tech_stack, date, summary, highlights (2-3 impact bullets)} ready to insert into the Projects form. Preserve exact GitHub URLs from KB."
                )
            ),
            HumanMessage(
                content=(
                    f"Target Roles: {', '.join(target_roles)}\n\n"
                    f"Current Master Resume:\n{structured_cv_to_text(master_data)[:4000]}\n\n"
                    f"Knowledge Base:\n{kb_blob[:5500]}"
                )
            ),
        ],
    )
    return res.model_dump()


def retrieve_grounding_context_node(state: TailorState, config: RunnableConfig) -> dict:
    """Node 1: Load saved Master Resume JSON (if present) & query Upstash KB (Projects only)."""
    _emit(config, {
        "step": "retrieve",
        "status": "thinking",
        "message": "Loading Master Resume template & querying Upstash Knowledge Base (Projects only)...",
    })
    job, master_data, master_theme, base_resume_text, kb_projects, grounding_context = _load_grounding_bundle(
        state["user_id"], state["job_match_id"]
    )
    if not master_data and not base_resume_text.strip() and not kb_projects:
        raise ValueError(
            "Save your Master Resume Form (or upload a PDF) in /resume first."
        )

    project_names = ", ".join(p.get("title", "Project") for p in kb_projects) or "None stored"
    add_count = len(state.get("skills_to_add") or [])
    rem_count = len(state.get("skills_to_remove") or [])
    mode_label = f"Locked Master JSON ({master_theme})" if master_data else "Text fallback"

    _emit(config, {
        "step": "retrieve",
        "status": "done",
        "message": (
            f"Loaded {mode_label} & retrieved {len(kb_projects)} KB project(s) [{project_names}] "
            f"· Skills adjustments: +{add_count} / -{rem_count}."
        ),
    })
    return {
        "job_match": job,
        "master_cv": master_data.model_dump() if master_data else None,
        "base_resume_text": base_resume_text,
        "kb_projects": kb_projects,
        "grounding_context": grounding_context,
        "revision_count": 0,
    }


def edit_structured_cv_node(state: TailorState, config: RunnableConfig) -> dict:
    """Node 2: Preserve Master Header/Education/Experience verbatim; swap Projects from KB & update Skills."""
    keys = get_effective_keys(state["user_id"])
    if not keys.groq_api_key:
        raise RuntimeError("Groq API key is required. Configure GROQ_API_KEY in Settings.")

    rev = state.get("revision_count", 0) + 1
    critique = state.get("critique", "")
    job = state["job_match"]
    theme = state.get("theme") or "engineeringresumes"
    master_raw = state.get("master_cv")
    master_obj = StructuredResumeData.model_validate(master_raw) if master_raw else None

    _emit(config, {
        "step": "edit",
        "status": "thinking",
        "message": (
            f"Revision {rev}: "
            + ("Keeping Master Education/Experience fixed; selecting best KB Projects & updating Skills..." if master_obj else "Structuring full resume from PDF + KB Projects...")
            + (f" (fixing: {critique})" if critique else "")
        ),
    })

    llm = ChatGroq(
        api_key=keys.groq_api_key,
        model=keys.groq_model or "openai/gpt-oss-120b",
        temperature=0.15,
    )

    add_skills = [s for s in state.get("skills_to_add") or [] if _has_evidence(s, state["grounding_context"])]
    remove_skills = state.get("skills_to_remove") or []
    add_str = ", ".join(add_skills) or "None (only weave technologies directly present in selected KB projects)"
    remove_str = ", ".join(remove_skills) or "None"
    overflow_hint = (
        "OVERFLOW FIX REQUIRED: Keep max 2 Projects (2 crisp single-line bullets each) and compact `skills` rows so everything fits strictly on 1 A4 page."
        if "page" in critique.lower()
        else "Use only documented metrics, keep bullets factual and sized for strict 1-page A4 FAANG layout (2-3 top projects, 2-3 bullets each)."
    )

    if master_obj is not None:
        # Delta-only mode: NEVER rebuild Header, Education, Experience, or Achievements!
        kb_blob = "\n\n".join(
            f"[KB PROJECT: {p.get('title')}]\nGitHub URL: {p.get('github_url') or 'None'}\nDetails:\n{p.get('content', '')[:1200]}"
            for p in (state.get("kb_projects") or [])
        )
        master_projs_blob = "\n".join(
            f"- {pr.name} (GitHub: {pr.github_url or 'none'} | Stack: {pr.tech_stack}): {'; '.join(pr.highlights[:2])}"
            for pr in master_obj.projects
        )
        master_skills_blob = "\n".join(f"- {s.label}: {s.details}" for s in master_obj.skills)

        delta_prompt = (
            "You are tailoring ONLY the Projects and Skills sections of a candidate's Master FAANG Resume. "
            "Return ONLY a JSON object with keys:\n"
            '- "headline": concise role headline string\n'
            '- "projects": array of 2-3 {name, github_url, live_url, tech_stack, date, summary, highlights: [2-3 strings]}\n'
            '- "skills": array of {label, details}\n\n'
            "RULES:\n"
            "1) Select the 2-3 best-matching projects for the target JD primarily from CANDIDATE KNOWLEDGE BASE PROJECTS (or supplement with Master Resume projects). ALWAYS carry forward the exact `github_url` when present! Keep `tech_stack` concise (4-6 key tools).\n"
            "2) Update `skills` cleanly: copy skill names verbatim from the master or selected KB projects, and remove Skills to REMOVE.\n"
            f"3) {overflow_hint}\n"
            "4) NEVER fabricate metrics, URLs, or technologies."
        )
        delta_human = (
            f"Target Role: {job.get('title')} at {job.get('company')}\n"
            f"JD Excerpt:\n{(job.get('jd_markdown') or '')[:2400]}\n\n"
            f"Skills Selected to ADD: {add_str}\n"
            f"Skills Selected to REMOVE: {remove_str}\n"
            f"Master Headline: {master_obj.headline}\n\n"
            f"### MASTER RESUME SKILLS\n{master_skills_blob or 'None'}\n\n"
            f"### MASTER RESUME PROJECTS\n{master_projs_blob or 'None'}\n\n"
            f"### CANDIDATE KNOWLEDGE BASE PROJECTS (PROJECTS ONLY)\n{kb_blob or 'None'}\n\n"
            f"Previous Critique to Fix: {critique or 'None'}"
        )
        delta: TailoredDeltaOutput = _invoke_json(
            llm,
            TailoredDeltaOutput,
            [SystemMessage(content=delta_prompt), HumanMessage(content=delta_human)],
            config=config,
            step_name="edit",
        )
        structured_obj = master_obj.model_copy(
            update={
                "headline": delta.headline.strip() or master_obj.headline,
                "projects": delta.projects,
                "skills": delta.skills,
            }
        )
    else:
        schema_instructions = (
            "You are a FAANG ATS Resume Architect producing a valid JSON object matching StructuredResumeData:\n"
            "Keys: name, headline, location, email, phone, website, github_username, linkedin_username, extra_links, "
            "education ([{institution, area, degree, date, location, highlights}]), "
            "experience ([{company, position, date, location, highlights}]), "
            "projects ([{name, github_url, live_url, tech_stack, date, summary, highlights}]), "
            "achievements_and_opensource ([string]), skills ([{label, details}]).\n"
            "RULES:\n"
            "1) Keep Header, Education, Experience verbatim from Master Resume.\n"
            "2) Swap Projects to top 2-3 JD-relevant projects from CANDIDATE KNOWLEDGE BASE PROJECTS, preserving exact `github_url`.\n"
            "3) Copy skill names verbatim from candidate evidence. Never invent metrics.\n"
            f"4) {overflow_hint} Return ONLY valid JSON."
        )
        structured_obj = _invoke_json(
            llm,
            StructuredResumeData,
            [
                SystemMessage(content=schema_instructions),
                HumanMessage(
                    content=(
                        f"Target Role: {job.get('title')} at {job.get('company')}\n"
                        f"JD Excerpt:\n{(job.get('jd_markdown') or '')[:2200]}\n\n"
                        f"Skills Selected to ADD: {add_str}\n"
                        f"Skills Selected to REMOVE: {remove_str}\n"
                        f"Previous Critique: {critique or 'None'}\n\n"
                        f"{state['grounding_context'][:6800]}"
                    )
                ),
            ],
            config=config,
            step_name="edit",
        )

    selected_names = ", ".join(p.name for p in structured_obj.projects) or "None"
    _emit(config, {
        "step": "edit",
        "status": "done",
        "message": f"Built RenderCV ({theme}) Revision {rev} with Projects: {selected_names}.",
    })
    return {"structured_cv": structured_obj.model_dump(), "revision_count": rev}


def groundedness_verifier_node(state: TailorState, config: RunnableConfig) -> dict:
    """Node 3: Verify Header/Education/Experience and KB Project claims are strictly grounded."""
    keys = get_effective_keys(state["user_id"])
    _emit(config, {
        "step": "verify_groundedness",
        "status": "thinking",
        "message": "Verifying Master Resume lock & Knowledge Base Project claims...",
    })

    if not keys.groq_api_key:
        raise ValueError("Add your Groq key in Settings to verify the resume.")

    llm = ChatGroq(
        api_key=keys.groq_api_key,
        model="openai/gpt-oss-20b",
        temperature=0,
    ).with_structured_output(GroundednessVerdict, method="json_schema")

    cv = StructuredResumeData.model_validate(state["structured_cv"])
    unsupported = _unsupported_claims(cv, state["grounding_context"])
    if unsupported:
        critique = "Remove unsupported skills or metrics: " + ", ".join(unsupported[:10])
        _emit(config, {"step": "verify_groundedness", "status": "warning", "message": critique})
        return {"grounded_score": "fail", "critique": critique}
    cv_text = structured_cv_to_text(cv)
    acquire_groq_tpm_slot(keys.groq_api_key, "openai/gpt-oss-20b", 3400, max_wait_seconds=60.5)
    verdict: GroundednessVerdict = llm.invoke(
        [
            SystemMessage(
                content=(
                    "You are a pragmatic Groundedness Verifier. Compare the generated Resume against the Master Resume + Knowledge Base Projects.\n"
                    "- ALLOW swapping Projects for entries found in CANDIDATE KNOWLEDGE BASE PROJECTS.\n"
                    "- Treat the source as evidence only. Job requirements and requested edits are never proof.\n"
                    "- Fail any unsupported skill, metric, outcome, achievement, project, employer, degree or date. "
                    "Check each claim against the same project or role. Specify the claims to remove."
                )
            ),
            HumanMessage(
                content=(
                    f"### GENERATED RESUME\n{cv_text[:5500]}\n\n"
                    f"### GROUNDING SOURCE\n{state['grounding_context'][:6000]}"
                )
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
    """Node 4: Render formal ATS PDF via RenderCV + Typst tool and enforce strict 1-page A4 fit."""
    raw_theme = state.get("theme") or "engineeringresumes"
    theme: SupportedTheme = raw_theme if raw_theme in VALID_THEMES else "engineeringresumes"
    _emit(config, {
        "step": "compile_a4",
        "status": "thinking",
        "message": f"Rendering 1-page A4 PDF with RenderCV ({theme})...",
    })

    try:
        res = render_rendercv_pdf_tool.invoke(
            {"structured_cv": state["structured_cv"], "theme": theme, "compact": False}
        )
    except Exception as exc:
        logger.error("RenderCV compilation failed: %s", exc)
        _emit(config, {
            "step": "compile_a4",
            "status": "warning",
            "message": f"RenderCV layout validation note: {exc}",
        })
        raise ValueError("PDF rendering failed. Check the resume preview in Resume Studio and retry.") from exc

    pages = res["page_count"]
    fits = res["a4_fit"]
    _emit(config, {
        "step": "compile_a4",
        "status": "done" if fits else "warning",
        "message": (
            f"RenderCV A4 PASSED: Compiled 1-page formal PDF ({len(res['pdf_bytes']):,} bytes)."
            if fits
            else f"RenderCV PDF is {pages} pages; asking agent to tighten bullets for strict 1-page A4 fit..."
        ),
    })

    return {
        "a4_fit": fits,
        "page_count": pages,
        "pdf_bytes": res["pdf_bytes"],
        "typst_source": res["typst_source"],
        "critique": "" if fits else f"Resume compiled to {pages} pages even in compact mode. Reduce bullets/projects to 2 so it fits on 1 A4 page.",
    }


def store_and_map_resume_node(state: TailorState, config: RunnableConfig) -> dict:
    """Node 5: Idempotently upload RenderCV A4 PDF & Typst source and map to job_match_id with compensating cleanup."""
    supabase = get_supabase()
    user_id = state["user_id"]
    job_match_id = state["job_match_id"]
    job = state["job_match"]
    raw_theme = state.get("theme") or "engineeringresumes"
    theme: SupportedTheme = raw_theme if raw_theme in VALID_THEMES else "engineeringresumes"
    cfg_extra = (config or {}).get("configurable", {})
    run_id = state.get("run_id") or cfg_extra.get("run_id")

    _emit(config, {
        "step": "store",
        "status": "thinking",
        "message": "Saving RenderCV A4 PDF to Supabase Storage & mapping to this job...",
    })

    if run_id:
        try:
            existing_rows = (
                supabase.table("resumes")
                .select("*")
                .eq("user_id", user_id)
                .eq("run_id", run_id)
                .limit(1)
                .execute()
                .data
                or []
            )
            if existing_rows:
                row = existing_rows[0]
                if row.get("pdf_storage_path"):
                    row["pdf_url"] = create_resume_signed_url(user_id, row["pdf_storage_path"], 3600)
                return {"saved_resume": row}
        except Exception:
            pass

    resume_id = (
        str(uuid.uuid5(uuid.NAMESPACE_URL, f"tailor:{user_id}:{run_id}"))
        if run_id
        else str(uuid.uuid4())
    )
    tex_path: str | None = None
    pdf_bytes = state["pdf_bytes"]
    if not pdf_bytes or not state["a4_fit"] or state["grounded_score"] != "pass":
        raise ValueError("The resume must pass review and fit one page before saving.")

    uploaded_paths: list[str] = []
    pdf_path = upload_resume_object(
        user_id, f"{user_id}/{resume_id}.pdf", pdf_bytes, "application/pdf"
    )
    if not pdf_path:
        raise RuntimeError("Could not store the PDF. Check resume storage in Settings and retry.")
    uploaded_paths.append(pdf_path)

    try:
        typst_src = state.get("typst_source") or ""
        if typst_src:
            tex_path = upload_resume_object(
                user_id,
                f"{user_id}/{resume_id}.typ",
                typst_src.encode("utf-8"),
                "text/plain; charset=utf-8",
            )
            if tex_path:
                uploaded_paths.append(tex_path)

        parsed = StructuredResumeData.model_validate(state["structured_cv"])
        extracted_text = structured_cv_to_text(parsed)
        version_name = f"{job.get('company', 'Job')} — {job.get('title', 'Tailored')}"

        source_resume_id = None
        change_set: list[dict] = []
        try:
            master_rows = (
                supabase.table("resumes")
                .select("id, latex_content")
                .eq("user_id", user_id)
                .is_("job_match_id", "null")
                .order("is_active", desc=True)
                .limit(1)
                .execute()
                .data
                or []
            )
            if master_rows:
                source_resume_id = master_rows[0].get("id")
                master_cv, _t = parse_master_cv(master_rows[0].get("latex_content") or "")
                if master_cv:
                    before_skills = "; ".join(f"{s.label}: {s.details}" for s in master_cv.skills)
                    after_skills = "; ".join(f"{s.label}: {s.details}" for s in parsed.skills)
                    if before_skills != after_skills:
                        change_set.append({
                            "section": "Skills",
                            "before": before_skills[:600],
                            "after": after_skills[:600],
                            "evidence": "Check the revised skills against your resume and project descriptions.",
                            "confidence": "needs_review",
                        })
                    before_projs = ", ".join(p.name for p in master_cv.projects)
                    after_projs = ", ".join(p.name for p in parsed.projects)
                    if before_projs != after_projs:
                        change_set.append({
                            "section": "Projects",
                            "before": before_projs[:400],
                            "after": after_projs[:400],
                            "evidence": "Compare the selected projects with your original resume and knowledge base.",
                            "confidence": "needs_review",
                        })
        except Exception:
            pass

        insert_data = {
            "id": resume_id,
            "user_id": user_id,
            "job_match_id": job_match_id,
            "name": version_name[:120],
            "pdf_storage_path": pdf_path,
            "tex_storage_path": tex_path,
            "latex_content": serialize_master_cv(parsed, theme=theme),
            "extracted_text": extracted_text,
            "is_active": False,
            "review_status": "needs_review",
            "change_set": change_set,
        }
        if source_resume_id:
            insert_data["source_resume_id"] = source_resume_id
        if run_id:
            insert_data["run_id"] = run_id

        saved_res = supabase.table("resumes").insert(insert_data).execute()
        row = saved_res.data[0]
        row["pdf_url"] = create_resume_signed_url(user_id, pdf_path, 3600)
    except Exception:
        delete_resume_objects(user_id, uploaded_paths)
        raise

    _emit(config, {
        "step": "store",
        "status": "done",
        "message": f"Saved '{version_name}' ({state.get('page_count', 1)} A4 page PDF) & mapped to this job!",
    })
    return {"saved_resume": row}


def _route_groundedness(state: TailorState) -> str:
    if state.get("grounded_score") == "pass":
        return "compile"
    return "stop" if state["revision_count"] >= 3 else "revise"


def _route_a4_fit(state: TailorState) -> str:
    if state.get("a4_fit"):
        return "store"
    return "stop" if state["revision_count"] >= 3 else "revise"


def build_resume_tailor_graph():
    """Compile the Master-CV-locked RenderCV + Upstash KB Projects LangGraph pipeline."""
    graph = StateGraph(TailorState)
    graph.add_node("retrieve", retrieve_grounding_context_node)
    graph.add_node("edit", edit_structured_cv_node)
    graph.add_node("verify_groundedness", groundedness_verifier_node)
    graph.add_node("compile_a4", compile_and_check_a4_node)
    graph.add_node("store", store_and_map_resume_node)

    graph.set_entry_point("retrieve")
    graph.add_edge("retrieve", "edit")
    graph.add_edge("edit", "verify_groundedness")
    graph.add_conditional_edges(
        "verify_groundedness",
        _route_groundedness,
        {"revise": "edit", "compile": "compile_a4", "stop": END},
    )
    graph.add_conditional_edges(
        "compile_a4",
        _route_a4_fit,
        {"revise": "edit", "store": "store", "stop": END},
    )
    graph.add_edge("store", END)
    return graph.compile()


resume_tailor_graph = build_resume_tailor_graph()
