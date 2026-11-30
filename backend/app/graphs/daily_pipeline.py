import logging
import time
from typing import Callable, TypedDict
from langchain_core.messages import HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from langchain_groq import ChatGroq
from langgraph.graph import END, StateGraph
from pydantic import BaseModel, Field
from tavily import TavilyClient

from app.config import get_settings
from app.db import get_supabase
from app.services.emailer import send_daily_digest_email
from app.services.embeddings import embed_query

logger = logging.getLogger(__name__)


def _emit(config: RunnableConfig | None, event: dict) -> None:
    """Emit a progress/thinking event if a stream callback is configured."""
    if not config:
        return
    cb: Callable[[dict], None] | None = config.get("configurable", {}).get("emit")
    if cb:
        cb(event)


class PipelineState(TypedDict):
    user_profile: dict
    search_plan: dict
    search_queries: list[str]
    search_urls: list[str]
    extracted_jobs: list[dict]
    filtered_jobs: list[dict]
    analyzed_jobs: list[dict]
    email_status: str


class SearchPlanResult(BaseModel):
    candidate_summary: str = Field(
        description="Concise summary extracted from the resume: degree/graduation year, core skills, and project highlights."
    )
    research_prompt: str = Field(
        description=(
            "A structured opportunity research prompt tailored to this candidate's resume, "
            "prioritizing currently open roles, early-stage/YC/recently funded startups, "
            "locations mentioned in their profile/resume (e.g. India, Bangalore, Hyderabad, Remote), "
            "and strict verification rules."
        )
    )
    search_queries: list[str] = Field(
        description=(
            "5 targeted web search queries for Tavily targeting specific open postings on "
            "Greenhouse/Lever/Ashby, LinkedIn (linkedin.com/jobs or hiring posts), X.com (x.com hiring posts), "
            "YC Jobs, Wellfound, and other reputable job portals."
        )
    )


class JobFilterResult(BaseModel):
    company_name: str = Field(description="Extracted company/startup name.")
    company_verified: bool = Field(
        description="True if this is an authentic, identifiable company posting (not a generic portal or dead/404 page)."
    )
    is_good_company: bool = Field(
        description="True if the company appears legitimate, reputable, and worth applying to (rejects scam, pay-to-play training mills, MLM, or low-signal agencies)."
    )
    company_tier: str = Field(
        description="Brief label such as 'YC Startup', 'Funded Startup', 'Established Tech', 'Early Startup', or 'Low-Signal / Spam'."
    )
    is_open: bool = Field(
        description="True if applications appear currently open and not expired/closed."
    )
    location: str = Field(
        description="Location and remote/hybrid/on-site status (e.g. 'Bangalore · Hybrid' or 'Remote')."
    )
    posting_year: str = Field(
        description="Date or year the opening was posted or cohort year (e.g. '2026' or 'Last 7 days'), or 'Not listed'."
    )
    experience_matches: bool = Field(
        description="True if required years of experience matches the candidate's background (reject roles requiring several years of experience for freshers/interns)."
    )
    priority_rank: int = Field(
        ge=1,
        le=10,
        description="Application priority 1-10 (10 = recently funded/YC startup, small team, posted within 7 days, strong skill match).",
    )
    keep: bool = Field(
        description="True only if company_verified, is_good_company, is_open, and experience_matches are all True and role fits."
    )
    reason: str = Field(
        description="Concise agent reasoning covering company legitimacy/quality, open status, year/experience match, and priority."
    )


class JobAnalysisResult(BaseModel):
    company: str = Field(description="Company name extracted from the JD or URL.")
    title: str = Field(description="Exact job title.")
    compensation: str = Field(description="Salary/stipend/compensation range if disclosed, else 'Not disclosed'.")
    match_score: int = Field(ge=0, le=100, description="0-100 fit score comparing JD to resume and KB.")
    missing_keywords: list[str] = Field(description="Important ATS keywords/skills in the JD missing from the resume.")
    summary: str = Field(description="Concise 2-3 sentence summary of the role and why the candidate's profile is a good fit.")
    extracted_questions: list[str] = Field(description="Public custom application questions found in the posting, if any.")
    draft_answers: list[str] = Field(description="Tailored draft answers corresponding 1-to-1 with extracted_questions.")


def _detect_ats(url: str) -> str:
    lower = url.lower()
    if "greenhouse.io" in lower:
        return "greenhouse"
    if "lever.co" in lower:
        return "lever"
    if "ashbyhq.com" in lower:
        return "ashby"
    return "other"


def draft_search_plan(state: PipelineState, config: RunnableConfig) -> dict:
    """Node 0: Read candidate resume & preferences to draft a tailored opportunity research prompt & search queries."""
    settings = get_settings()
    profile = state["user_profile"]
    roles = profile.get("target_roles") or ["AI Engineer", "Software Engineer"]
    locations = profile.get("preferred_locations") or ["Remote"]
    exp = profile.get("years_experience", 0)
    min_comp = profile.get("min_compensation") or "Paid / Competitive"
    resume_text = profile.get("resume_text") or ""

    _emit(config, {
        "step": "plan",
        "status": "thinking",
        "message": (
            f"Reading your Master Resume for {len(roles)} role(s) ({', '.join(roles)}) "
            f"in {', '.join(locations)}..."
        ),
    })

    if not settings.GROQ_API_KEY:
        joined_roles = " OR ".join(f'"{r}"' for r in roles[:3])
        joined_locs = " OR ".join(f'"{l}"' for l in locations[:3])
        fallback_queries = [
            f"({joined_roles}) ({joined_locs}) (site:boards.greenhouse.io OR site:jobs.lever.co OR site:ashbyhq.com)",
            f"({joined_roles}) ({joined_locs}) (site:linkedin.com/jobs OR site:linkedin.com/posts)",
            f'({joined_roles}) ("hiring" OR "apply" OR "DM") ({joined_locs}) site:x.com',
            f"({joined_roles}) ({joined_locs}) (site:ycombinator.com/companies OR site:wellfound.com OR site:internshala.com)",
        ]
        return {"search_plan": {}, "search_queries": fallback_queries}

    llm = ChatGroq(
        api_key=settings.GROQ_API_KEY,
        model="openai/gpt-oss-20b",
        temperature=0.1,
    ).with_structured_output(SearchPlanResult, method="json_schema")

    system_prompt = (
        "You are an expert Opportunity Research Strategist.\n"
        "Given the candidate's Master Resume and preferences, do two things:\n"
        "1) Draft a crisp, structured Opportunity Research Prompt modeled on best-in-class startup/AI job hunting:\n"
        "   - Target paid internships, entry-level, or matching-experience roles at early-stage/YC/recently-funded startups and tech companies\n"
        "   - Prioritize locations from their resume/preferences (e.g. India: Bangalore, Hyderabad, Remote if applicable)\n"
        "   - Extract their exact degree/graduation year, technical skills, and deployed projects from the resume\n"
        "   - Enforce strict verification: real open roles only, exclude expired/generic portals, verify experience level matches\n"
        "2) Generate 5 high-signal web search queries for Tavily covering ALL of these channels:\n"
        "   - Query 1: ATS boards (site:boards.greenhouse.io OR site:jobs.lever.co OR site:ashbyhq.com)\n"
        "   - Query 2: LinkedIn jobs & hiring posts (site:linkedin.com/jobs OR site:linkedin.com/posts)\n"
        "   - Query 3: X.com / Twitter founder & engineering hiring posts (site:x.com \"hiring\")\n"
        "   - Query 4: YC & startup portals (site:ycombinator.com/companies OR site:wellfound.com)\n"
        "   - Query 5: Regional/general job portals (site:internshala.com OR site:naukri.com OR site:cutshort.io OR startup career pages)"
    )

    try:
        plan: SearchPlanResult = llm.invoke(
            [
                SystemMessage(content=system_prompt),
                HumanMessage(
                    content=(
                        f"Target Roles (search all): {roles}\n"
                        f"Preferred Locations: {locations}\n"
                        f"Years of Experience: {exp}\n"
                        f"Min Compensation: {min_comp}\n\n"
                        f"Master Resume:\n{resume_text[:5000] or 'No resume pasted yet.'}"
                    )
                ),
            ]
        )
        _emit(config, {
            "step": "plan",
            "status": "done",
            "message": (
                f"Drafted Resume-Aware Search Prompt ({plan.candidate_summary}):\n"
                f"{plan.research_prompt[:450]}{'...' if len(plan.research_prompt) > 450 else ''}"
            ),
        })
        return {
            "search_plan": plan.model_dump(),
            "search_queries": plan.search_queries[:6],
        }
    except Exception as exc:
        logger.warning("Search plan drafting failed (%s); using default queries", exc)
        fallback_queries = [
            f'("{r}") (site:boards.greenhouse.io OR site:jobs.lever.co OR site:ashbyhq.com)'
            for r in roles[:3]
        ]
        _emit(config, {
            "step": "plan",
            "status": "warning",
            "message": f"Using fallback search queries ({exc}).",
        })
        return {"search_plan": {}, "search_queries": fallback_queries}


def discover_jobs(state: PipelineState, config: RunnableConfig) -> dict:
    """Node 1: Execute drafted search queries via Tavily and deduplicate."""
    settings = get_settings()
    profile = state["user_profile"]
    user_id = profile["user_id"]
    queries = state.get("search_queries") or []

    if not settings.TAVILY_API_KEY:
        logger.warning("TAVILY_API_KEY not configured; skipping job discovery")
        _emit(config, {"step": "discover", "status": "warning", "message": "TAVILY_API_KEY not configured."})
        return {"search_urls": []}

    tavily = TavilyClient(api_key=settings.TAVILY_API_KEY)
    supabase = get_supabase()

    existing_resp = (
        supabase.table("job_matches")
        .select("url")
        .eq("user_id", user_id)
        .execute()
    )
    existing_urls = {row["url"] for row in (existing_resp.data or [])}

    discovered_urls: list[str] = []
    seen = set(existing_urls)

    for query in queries[:6]:
        _emit(config, {
            "step": "discover",
            "status": "thinking",
            "message": f"Searching web: {query}",
        })
        try:
            res = tavily.search(query=query, max_results=5, search_depth="advanced", days=14)
            for item in res.get("results", []):
                url = item.get("url", "").strip()
                if url and url not in seen:
                    seen.add(url)
                    discovered_urls.append(url)
        except Exception as exc:
            logger.error("Tavily search failed for query %s: %s", query, exc)
            _emit(config, {
                "step": "discover",
                "status": "warning",
                "message": f"Search error: {exc}",
            })

    selected = discovered_urls[:8]
    _emit(config, {
        "step": "discover",
        "status": "done",
        "message": f"Discovered {len(selected)} new unique opportunity URL(s) across ATS, LinkedIn, X.com & job portals.",
    })
    return {"search_urls": selected}


def extract_jds(state: PipelineState, config: RunnableConfig) -> dict:
    """Node 2: Extract clean Markdown JDs and application questions via Tavily."""
    urls = state.get("search_urls") or []
    if not urls:
        _emit(config, {"step": "extract", "status": "done", "message": "No new URLs to extract."})
        return {"extracted_jobs": []}

    _emit(config, {
        "step": "extract",
        "status": "thinking",
        "message": f"Extracting full Markdown JDs & application questions from {len(urls)} posting(s)...",
    })

    settings = get_settings()
    tavily = TavilyClient(api_key=settings.TAVILY_API_KEY)
    extracted: list[dict] = []

    try:
        res = tavily.extract(urls=urls[:8])
        for item in res.get("results", []):
            raw_content = item.get("raw_content") or item.get("content") or ""
            url = item.get("url", "")
            if url and raw_content:
                extracted.append(
                    {
                        "url": url,
                        "source_ats": _detect_ats(url),
                        "jd_markdown": raw_content[:12000],
                    }
                )
    except Exception as exc:
        logger.error("Tavily extract failed: %s", exc)
        _emit(config, {"step": "extract", "status": "warning", "message": f"Extract error: {exc}"})

    _emit(config, {
        "step": "extract",
        "status": "done",
        "message": f"Successfully extracted {len(extracted)} job description(s).",
    })
    return {"extracted_jobs": extracted}


def filter_jobs(state: PipelineState, config: RunnableConfig) -> dict:
    """Node 3: Strictly verify company, open status, year/experience match, and priority rank."""
    jobs = state.get("extracted_jobs") or []
    if not jobs:
        _emit(config, {"step": "filter", "status": "done", "message": "No extracted jobs to verify."})
        return {"filtered_jobs": []}

    settings = get_settings()
    if not settings.GROQ_API_KEY:
        return {"filtered_jobs": jobs}

    _emit(config, {
        "step": "filter",
        "status": "thinking",
        "message": f"Verifying company authenticity, open status & experience/year match for {len(jobs)} posting(s)...",
    })

    profile = state["user_profile"]
    plan_summary = (state.get("search_plan") or {}).get("candidate_summary", "")
    llm = ChatGroq(
        api_key=settings.GROQ_API_KEY,
        model="openai/gpt-oss-20b",
        temperature=0,
    ).with_structured_output(JobFilterResult, method="json_schema")

    surviving: list[dict] = []
    criteria = (
        f"Candidate Summary: {plan_summary}\n"
        f"Target roles: {profile.get('target_roles')}\n"
        f"Preferred locations: {profile.get('preferred_locations') or ['Any / Remote']}\n"
        f"Candidate years of experience: {profile.get('years_experience')}\n"
        f"Minimum compensation: {profile.get('min_compensation') or 'Any'}"
    )

    for job in jobs:
        try:
            decision: JobFilterResult = llm.invoke(
                [
                    SystemMessage(
                        content=(
                            "You are a strict opportunity verification & company-quality agent.\n"
                            "1) Verify the company is real, reputable, and worth applying to (is_good_company=False for pay-to-play training programs, unpaid certificate mills, spam, or generic job portals).\n"
                            "2) Verify this is a specific active opening (exclude expired/closed jobs).\n"
                            "3) Extract location/remote status and any posting date/year or graduation cohort year.\n"
                            "4) Check whether required experience matches the candidate (reject opportunities requiring several years of experience if candidate is entry-level/fresher).\n"
                            "5) Assign priority_rank 1-10 (higher for YC/recently-funded startups, small teams, recent postings, strong skill overlap)."
                        )
                    ),
                    HumanMessage(
                        content=f"Candidate Criteria:\n{criteria}\n\nURL: {job['url']}\n\nJob Posting:\n{job['jd_markdown'][:4000]}"
                    ),
                ]
            )
            _emit(config, {
                "step": "filter",
                "status": "keep" if decision.keep else "reject",
                "company": decision.company_name,
                "company_verified": decision.company_verified and decision.is_open and decision.is_good_company,
                "posting_year": decision.posting_year,
                "experience_matches": decision.experience_matches,
                "message": (
                    f"{'KEPT' if decision.keep else 'REJECTED'} {decision.company_name} [{decision.company_tier}] "
                    f"(Priority {decision.priority_rank}/10 · Good Company: {'Yes' if decision.is_good_company else 'No'} · "
                    f"Year: {decision.posting_year} · Exp Match: {'Yes' if decision.experience_matches else 'No'}) — {decision.reason}"
                ),
            })
            if decision.keep:
                job["location"] = decision.location
                job["posting_year"] = decision.posting_year
                job["priority_rank"] = decision.priority_rank
                surviving.append(job)
        except Exception as exc:
            logger.warning("Filter failed for %s (%s); keeping by default", job["url"], exc)
            _emit(config, {
                "step": "filter",
                "status": "warning",
                "message": f"Verification fallback (kept) for {job['url']}: {exc}",
            })
            surviving.append(job)

    surviving.sort(key=lambda j: j.get("priority_rank", 5), reverse=True)
    _emit(config, {
        "step": "filter",
        "status": "done",
        "message": f"{len(surviving)} of {len(jobs)} posting(s) verified open and ranked by priority.",
    })
    return {"filtered_jobs": surviving}


def analyze_and_draft(state: PipelineState, config: RunnableConfig) -> dict:
    """Node 4: RAG + Groq 120b analysis & answer drafting with 12s rate-limit sleep."""
    jobs = state.get("filtered_jobs") or []
    if not jobs:
        _emit(config, {"step": "analyze", "status": "done", "message": "No verified jobs to analyze."})
        return {"analyzed_jobs": []}

    settings = get_settings()
    supabase = get_supabase()
    profile = state["user_profile"]
    user_id = profile["user_id"]
    resume_text = profile.get("resume_text") or "No resume provided."

    llm = ChatGroq(
        api_key=settings.GROQ_API_KEY,
        model="openai/gpt-oss-120b",
        temperature=0.2,
    ).with_structured_output(JobAnalysisResult, method="json_schema")

    analyzed: list[dict] = []

    for idx, job in enumerate(jobs):
        if idx > 0:
            _emit(config, {
                "step": "analyze",
                "status": "thinking",
                "message": "Pausing 12s to respect Groq free-tier TPM rate limit...",
            })
            time.sleep(12)

        _emit(config, {
            "step": "analyze",
            "status": "thinking",
            "message": f"Retrieving Global KB stories & analyzing priority job {idx + 1}/{len(jobs)} ({job['url']})...",
        })

        kb_context = "No knowledge base stories available."
        try:
            if settings.VOYAGE_API_KEY:
                jd_embedding = embed_query(job["jd_markdown"][:4000])
                kb_resp = supabase.rpc(
                    "match_kb_chunks",
                    {
                        "query_embedding": jd_embedding,
                        "match_user_id": user_id,
                        "match_count": 3,
                    },
                ).execute()
                if kb_resp.data:
                    kb_context = "\n\n".join(
                        f"[{row['category'].upper()}] {row['title']}: {row['content']}"
                        for row in kb_resp.data
                    )
        except Exception as exc:
            logger.warning("KB retrieval failed for %s: %s", job["url"], exc)

        system_prompt = (
            f"### CANDIDATE MASTER RESUME\n{resume_text}\n\n"
            f"### CANDIDATE GLOBAL KNOWLEDGE BASE\n{kb_context}\n\n"
            "### TASK\n"
            "Analyze the provided Job Description against the candidate's resume and knowledge base. "
            "Compute an honest match_score (0-100), list missing ATS keywords, write a crisp 2-3 sentence summary in second-person voice ('Your experience...') explaining why their profile is a good fit, "
            "extract any public custom application questions, and draft tailored, metric-backed answers."
        )

        try:
            analysis: JobAnalysisResult = llm.invoke(
                [
                    SystemMessage(content=system_prompt),
                    HumanMessage(content=f"URL: {job['url']}\n\nJob Description:\n{job['jd_markdown'][:8000]}"),
                ]
            )
        except Exception as exc:
            logger.error("Analysis failed for %s: %s", job["url"], exc)
            _emit(config, {
                "step": "analyze",
                "status": "warning",
                "message": f"Analysis failed for {job['url']}: {exc}",
            })
            continue

        insert_payload = {
            "user_id": user_id,
            "url": job["url"],
            "source_ats": job["source_ats"],
            "company": analysis.company,
            "title": analysis.title,
            "compensation": analysis.compensation,
            "jd_markdown": job["jd_markdown"],
            "match_score": analysis.match_score,
            "missing_keywords": analysis.missing_keywords,
            "summary": analysis.summary,
            "status": "new",
        }

        try:
            job_res = supabase.table("job_matches").insert(insert_payload).execute()
            saved_job = job_res.data[0]
            saved_job["location"] = job.get("location", "Remote / India")
            saved_job["posting_year"] = job.get("posting_year", "Recent")
            job_match_id = saved_job["id"]

            questions = analysis.extracted_questions or []
            drafts = analysis.draft_answers or []
            for q_idx, question in enumerate(questions):
                draft = drafts[q_idx] if q_idx < len(drafts) else ""
                supabase.table("application_answers").insert(
                    {
                        "job_match_id": job_match_id,
                        "user_id": user_id,
                        "question": question,
                        "draft_answer": draft,
                        "final_answer": draft,
                    }
                ).execute()

            analyzed.append(saved_job)
            _emit(config, {
                "step": "analyze",
                "status": "done",
                "message": (
                    f"Saved {analysis.company} — {analysis.title} "
                    f"({analysis.match_score}% match, {len(questions)} draft answer(s))."
                ),
            })
        except Exception as exc:
            logger.error("DB insert failed for %s: %s", job["url"], exc)
            _emit(config, {
                "step": "analyze",
                "status": "warning",
                "message": f"DB insert failed for {analysis.company}: {exc}",
            })

    return {"analyzed_jobs": analyzed}


def send_digest_email_node(state: PipelineState, config: RunnableConfig) -> dict:
    """Node 5: Send urgent HTML alert digest via Resend and log run in digest_logs."""
    settings = get_settings()
    supabase = get_supabase()
    profile = state["user_profile"]
    analyzed = state.get("analyzed_jobs") or []

    status = "skipped_no_jobs"
    if analyzed:
        _emit(config, {
            "step": "email",
            "status": "thinking",
            "message": f"Sending Urgent Alert digest for {len(analyzed)} verified role(s) via Resend...",
        })
        try:
            status = send_daily_digest_email(
                to_email=profile.get("email", ""),
                jobs=analyzed,
                frontend_url=settings.FRONTEND_URL,
            )
        except Exception as exc:
            logger.error("Failed to send digest email: %s", exc)
            status = f"error: {exc}"

    try:
        supabase.table("digest_logs").insert(
            {
                "user_id": profile["user_id"],
                "jobs_found": len(analyzed),
                "email_status": status,
            }
        ).execute()
    except Exception as exc:
        logger.error("Failed to log digest run: %s", exc)

    _emit(config, {
        "step": "email",
        "status": "done",
        "message": f"Digest complete: {len(analyzed)} job(s) found (Email status: {status}).",
    })
    return {"email_status": status}


def build_daily_pipeline_graph():
    """Compile and return the LangGraph daily job pipeline."""
    graph = StateGraph(PipelineState)
    graph.add_node("draft_search_plan", draft_search_plan)
    graph.add_node("discover_jobs", discover_jobs)
    graph.add_node("extract_jds", extract_jds)
    graph.add_node("filter_jobs", filter_jobs)
    graph.add_node("analyze_and_draft", analyze_and_draft)
    graph.add_node("send_digest_email", send_digest_email_node)

    graph.set_entry_point("draft_search_plan")
    graph.add_edge("draft_search_plan", "discover_jobs")
    graph.add_edge("discover_jobs", "extract_jds")
    graph.add_edge("extract_jds", "filter_jobs")
    graph.add_edge("filter_jobs", "analyze_and_draft")
    graph.add_edge("analyze_and_draft", "send_digest_email")
    graph.add_edge("send_digest_email", END)
    return graph.compile()


daily_pipeline_graph = build_daily_pipeline_graph()
