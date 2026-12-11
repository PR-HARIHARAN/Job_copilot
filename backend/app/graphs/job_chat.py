import asyncio
import logging
from typing import Any, AsyncIterator, Callable, TypedDict
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from langchain_groq import ChatGroq
from langgraph.graph import END, StateGraph

from app.db import get_supabase
from app.services.embeddings import embed_query
from app.services.user_keys import get_effective_keys
from app.services.vector_store import is_vector_configured, query_kb_vectors

logger = logging.getLogger(__name__)

# Stay well under Groq's 8,000 TPM limit for openai/gpt-oss-120b (leave ~3,200 tokens for output)
MAX_PROMPT_TOKENS = 4500
CHARS_PER_TOKEN = 4


def _est_tokens(text: str) -> int:
    return max(0, len(text) // CHARS_PER_TOKEN)


class ChatState(TypedDict):
    user_id: str
    job_match_id: str
    user_message: str
    custom_question: str | None
    job_match: dict
    resume_text: str
    application_answers: list[dict]
    kb_chunks: list[dict]
    chat_history: list[dict]
    compressed_history_summary: str
    messages: list[BaseMessage]


def _emit_tool(
    config: RunnableConfig | None,
    tool: str,
    status: str,
    detail: str,
) -> None:
    if not config:
        return
    cb: Callable[[dict[str, Any]], None] | None = config.get("configurable", {}).get("emit")
    if cb:
        cb({"type": "tool", "tool": tool, "status": status, "detail": detail})


def retrieve_context(state: ChatState, config: RunnableConfig) -> dict:
    """Node 1: Load job match, primary resume, draft answers, chat history, and top 3 KB matches."""
    supabase = get_supabase()
    user_id = state["user_id"]
    keys = get_effective_keys(user_id)
    job_match_id = state["job_match_id"]

    _emit_tool(config, "load_job_context", "running", "Loading job description & ATS gaps...")
    job_resp = (
        supabase.table("job_matches")
        .select("*")
        .eq("id", job_match_id)
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    job_match = job_resp.data or {}
    _emit_tool(
        config,
        "load_job_context",
        "done",
        f"{job_match.get('company', 'Company')} · {job_match.get('match_score', 0)}% match",
    )

    _emit_tool(config, "load_resumes", "running", "Loading tailored & master resume...")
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
        .select("name, extracted_text, job_match_id, is_active")
        .eq("user_id", user_id)
        .order("is_active", desc=True)
        .limit(5)
        .execute()
    )
    saved_rows = [r for r in (resumes_resp.data or []) if (r.get("extracted_text") or "").strip()]
    tailored = next((r for r in saved_rows if r.get("job_match_id") == job_match_id), None)
    active_saved = next((r for r in saved_rows if r.get("is_active")), None)

    # Pick the single highest-signal resume (avoid concatenating 5 duplicate copies)
    chosen = tailored or active_saved or (saved_rows[0] if saved_rows else None)
    if chosen:
        tag = " [TAILORED FOR THIS JOB]" if chosen.get("job_match_id") == job_match_id else ""
        resume_text = f"[{chosen['name']}{tag}]\n{chosen['extracted_text']}"
    else:
        resume_text = profile_resume

    _emit_tool(
        config,
        "load_resumes",
        "done",
        f"Loaded '{chosen['name']}'" if chosen else "Loaded master resume",
    )

    _emit_tool(config, "load_application_answers", "running", "Loading draft answers & history...")
    answers_resp = (
        supabase.table("application_answers")
        .select("*")
        .eq("job_match_id", job_match_id)
        .eq("user_id", user_id)
        .execute()
    )
    answers = answers_resp.data or []

    history_resp = (
        supabase.table("chat_messages")
        .select("role, content")
        .eq("job_match_id", job_match_id)
        .eq("user_id", user_id)
        .order("created_at", desc=False)
        .limit(20)
        .execute()
    )
    chat_history = history_resp.data or []
    _emit_tool(
        config,
        "load_application_answers",
        "done",
        f"{len(answers)} draft answer(s) · {len(chat_history)} prior turn(s)",
    )

    _emit_tool(config, "search_knowledge_base", "running", "Querying Upstash Vector KB...")
    kb_chunks: list[dict] = []
    query_text = state.get("custom_question") or state["user_message"]
    try:
        if (
            keys.voyage_api_key
            and query_text
            and is_vector_configured(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token)
        ):
            q_emb = embed_query(query_text, api_key=keys.voyage_api_key)
            kb_chunks = query_kb_vectors(
                url=keys.upstash_vector_rest_url,
                token=keys.upstash_vector_rest_token,
                user_id=user_id,
                query_vector=q_emb,
                top_k=3,
            )
    except Exception as exc:
        logger.warning("KB semantic search failed in job_chat: %s", exc)
    _emit_tool(
        config,
        "search_knowledge_base",
        "done",
        f"Retrieved {len(kb_chunks)} KB story/project(s)",
    )

    return {
        "job_match": job_match,
        "resume_text": resume_text,
        "application_answers": answers,
        "kb_chunks": kb_chunks,
        "chat_history": chat_history,
        "compressed_history_summary": "",
    }


def summarize_context(state: ChatState, config: RunnableConfig) -> dict:
    """Node 2: Summarize older chat turns and oversized JD/resume context so 120b never hits 8k TPM."""
    keys = get_effective_keys(state["user_id"])
    job_match = dict(state.get("job_match") or {})
    resume_text = state.get("resume_text") or ""
    kb_chunks = state.get("kb_chunks") or []
    answers = state.get("application_answers") or []
    chat_history = state.get("chat_history") or []

    jd_text = job_match.get("jd_markdown") or ""
    answers_blob = "\n".join(
        f"Q: {a.get('question')}\nA: {a.get('final_answer') or a.get('draft_answer')}"
        for a in answers
    )
    kb_blob = "\n".join(f"{c.get('title', '')}: {c.get('content', '')}" for c in kb_chunks)
    history_blob = "\n".join(f"{t['role']}: {t['content']}" for t in chat_history)

    raw_tokens = _est_tokens(
        resume_text + jd_text + answers_blob + kb_blob + history_blob + state["user_message"]
    )

    if raw_tokens <= MAX_PROMPT_TOKENS and len(chat_history) <= 6:
        _emit_tool(
            config,
            "summarize_context",
            "done",
            f"Context optimal (~{raw_tokens:,} est. tokens)",
        )
        return {}

    _emit_tool(
        config,
        "summarize_context",
        "running",
        f"Compressing ~{raw_tokens:,} est. tokens to fit 8k TPM window...",
    )

    summarizer = (
        ChatGroq(
            api_key=keys.groq_api_key,
            model="openai/gpt-oss-20b",
            temperature=0.1,
        )
        if keys.groq_api_key
        else None
    )

    # 1) Keep last 4 turns verbatim; summarize older turns
    recent_history = chat_history[-4:]
    older_history = chat_history[:-4]
    compressed_history_summary = ""
    if older_history:
        older_text = "\n".join(
            f"{t['role'].upper()}: {t['content'][:700]}" for t in older_history
        )
        if summarizer:
            try:
                res = summarizer.invoke(
                    [
                        SystemMessage(
                            content="Summarize this prior job-application chat in <=140 words. Preserve key user preferences, decisions, and metrics."
                        ),
                        HumanMessage(content=older_text[:6000]),
                    ]
                )
                compressed_history_summary = str(res.content or "").strip()
            except Exception as exc:
                logger.warning("History summarization fallback: %s", exc)
                compressed_history_summary = older_text[:500]
        else:
            compressed_history_summary = older_text[:500]

    # 2) Summarize long JD (>3,000 chars) into crisp requirements + custom questions
    if len(jd_text) > 3000 and summarizer:
        try:
            res = summarizer.invoke(
                [
                    SystemMessage(
                        content=(
                            "Distill this Job Description into <=350 words: "
                            "(1) Core technical requirements & stack, (2) Key responsibilities, "
                            "(3) Any custom application questions or perks. Preserve exact skill keywords."
                        )
                    ),
                    HumanMessage(content=jd_text[:9000]),
                ]
            )
            summarized_jd = str(res.content or "").strip()
            if summarized_jd:
                job_match["jd_markdown"] = summarized_jd
        except Exception as exc:
            logger.warning("JD summarization fallback: %s", exc)
            job_match["jd_markdown"] = jd_text[:3000]
    else:
        job_match["jd_markdown"] = jd_text[:3000]

    # 3) Hard-cap resume, KB chunks, and draft answers to guarantee <= MAX_PROMPT_TOKENS
    resume_text = resume_text[:4800]
    trimmed_answers = [
        {
            **a,
            "final_answer": (a.get("final_answer") or "")[:500],
            "draft_answer": (a.get("draft_answer") or "")[:500],
        }
        for a in answers[:6]
    ]
    trimmed_kb = [
        {**c, "content": (c.get("content") or "")[:650]}
        for c in kb_chunks[:3]
    ]

    new_tokens = _est_tokens(
        resume_text
        + (job_match.get("jd_markdown") or "")
        + compressed_history_summary
        + "\n".join(t["content"] for t in recent_history)
        + "\n".join(c["content"] for c in trimmed_kb)
    )
    _emit_tool(
        config,
        "summarize_context",
        "done",
        f"Compressed ~{raw_tokens:,} -> ~{new_tokens:,} est. tokens",
    )

    return {
        "job_match": job_match,
        "resume_text": resume_text,
        "application_answers": trimmed_answers,
        "kb_chunks": trimmed_kb,
        "chat_history": recent_history,
        "compressed_history_summary": compressed_history_summary,
    }


def prepare_messages(state: ChatState, config: RunnableConfig) -> dict:
    """Node 3: Build prompt with Resume + KB first (for caching), JD, and history."""
    _emit_tool(config, "prepare_prompt", "running", "Assembling grounded prompt...")
    job = state.get("job_match") or {}
    resume = (state.get("resume_text") or "No resume provided.")[:5000]
    kb_chunks = state.get("kb_chunks") or []
    answers = state.get("application_answers") or []
    history_summary = state.get("compressed_history_summary") or ""

    kb_text = (
        "\n\n".join(
            f"[{c.get('category', 'story').upper()}] {c.get('title', '')}: {(c.get('content', '') or '')[:700]}"
            for c in kb_chunks
        )
        if kb_chunks
        else "No matching knowledge base stories found."
    )

    answers_text = (
        "\n\n".join(
            f"Q: {a.get('question')}\nCurrent Draft: {(a.get('final_answer') or a.get('draft_answer') or '')[:500]}"
            for a in answers[:6]
        )
        if answers
        else "No pre-extracted questions for this posting."
    )

    missing_kw = ", ".join(job.get("missing_keywords") or [])
    summary_block = (
        f"\n\n### PRIOR CONVERSATION SUMMARY\n{history_summary}"
        if history_summary
        else ""
    )

    system_prompt = (
        f"### CANDIDATE MASTER RESUME\n{resume}\n\n"
        f"### RELEVANT KNOWLEDGE BASE STORIES\n{kb_text}\n\n"
        f"### TARGET JOB DESCRIPTION\n"
        f"Company: {job.get('company', '')}\n"
        f"Role: {job.get('title', '')}\n"
        f"Match Score: {job.get('match_score', 0)}%\n"
        f"Missing ATS Keywords: {missing_kw}\n\n"
        f"{(job.get('jd_markdown') or '')[:3500]}\n\n"
        f"### EXISTING DRAFT ANSWERS\n{answers_text}"
        f"{summary_block}\n\n"
        "### INSTRUCTIONS\n"
        "You are an expert career and application copilot. Help the candidate refine their application answers, "
        "weave in missing ATS keywords authentically using ONLY their real projects and stories from the Knowledge Base and saved resumes (never fabricate experience or metrics), "
        "or draft tailored responses to any custom application question they paste. "
        "Format your response in clean Markdown (headings, bullet points, bold highlights, and code/keyword spans where helpful). Be concise, specific, and metric-driven."
    )

    # Final safety clamp so total prompt never exceeds Groq's 8,000 TPM limit
    if len(system_prompt) > 15000:
        system_prompt = system_prompt[:15000]

    lc_messages: list[BaseMessage] = [SystemMessage(content=system_prompt)]
    for turn in (state.get("chat_history") or [])[-6:]:
        content = (turn["content"] or "")[:1200]
        if turn["role"] == "user":
            lc_messages.append(HumanMessage(content=content))
        else:
            lc_messages.append(AIMessage(content=content))

    prompt_text = state["user_message"]
    if state.get("custom_question"):
        prompt_text = (
            f"Please draft a tailored answer for this custom application question:\n\n"
            f"\"{state['custom_question']}\"\n\n"
            f"{state['user_message']}".strip()
        )

    lc_messages.append(HumanMessage(content=prompt_text))
    total_est = sum(_est_tokens(str(m.content)) for m in lc_messages)
    _emit_tool(
        config,
        "prepare_prompt",
        "done",
        f"{len(lc_messages)} msg(s) · ~{total_est:,} est. tokens",
    )
    return {"messages": lc_messages}


def build_job_chat_graph():
    """Compile the context-retrieval & summarization LangGraph for job chat."""
    graph = StateGraph(ChatState)
    graph.add_node("retrieve_context", retrieve_context)
    graph.add_node("summarize_context", summarize_context)
    graph.add_node("prepare_messages", prepare_messages)
    graph.set_entry_point("retrieve_context")
    graph.add_edge("retrieve_context", "summarize_context")
    graph.add_edge("summarize_context", "prepare_messages")
    graph.add_edge("prepare_messages", END)
    return graph.compile()


job_chat_graph = build_job_chat_graph()


async def stream_job_chat(
    user_id: str,
    job_match_id: str,
    user_message: str,
    custom_question: str | None = None,
) -> AsyncIterator[dict[str, Any]]:
    """Run LangGraph context retrieval & summarization, stream Groq 120b tokens, and persist turns."""
    keys = get_effective_keys(user_id)
    if not keys.groq_api_key:
        raise RuntimeError("Groq API key is required. Add your GROQ_API_KEY in Settings.")
    supabase = get_supabase()
    loop = asyncio.get_running_loop()
    tool_queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()

    def emit(event: dict[str, Any]) -> None:
        loop.call_soon_threadsafe(tool_queue.put_nowait, event)

    def run_graph() -> dict:
        try:
            return job_chat_graph.invoke(
                {
                    "user_id": user_id,
                    "job_match_id": job_match_id,
                    "user_message": user_message,
                    "custom_question": custom_question,
                    "job_match": {},
                    "resume_text": "",
                    "application_answers": [],
                    "kb_chunks": [],
                    "chat_history": [],
                    "compressed_history_summary": "",
                    "messages": [],
                },
                config={"configurable": {"emit": emit}},
            )
        finally:
            loop.call_soon_threadsafe(tool_queue.put_nowait, None)

    graph_future = loop.run_in_executor(None, run_graph)

    while True:
        evt = await tool_queue.get()
        if evt is None:
            break
        yield evt

    result = await graph_future

    persisted_user_msg = (
        f"[Custom Question] {custom_question}\n{user_message}".strip()
        if custom_question
        else user_message
    )
    supabase.table("chat_messages").insert(
        {
            "job_match_id": job_match_id,
            "user_id": user_id,
            "role": "user",
            "content": persisted_user_msg,
        }
    ).execute()

    primary_model = keys.groq_model or "openai/gpt-oss-120b"
    yield {
        "type": "tool",
        "tool": "groq_generate",
        "status": "running",
        "detail": f"Streaming response ({primary_model})...",
    }

    llm = ChatGroq(
        api_key=keys.groq_api_key,
        model=primary_model,
        temperature=0.3,
        streaming=True,
    )

    full_response = []
    async for chunk in llm.astream(result["messages"]):
        token = chunk.content
        if isinstance(token, str) and token:
            full_response.append(token)
            yield {"type": "token", "token": token}

    yield {
        "type": "tool",
        "tool": "groq_generate",
        "status": "done",
        "detail": "Response complete",
    }

    assistant_text = "".join(full_response)
    if assistant_text:
        supabase.table("chat_messages").insert(
            {
                "job_match_id": job_match_id,
                "user_id": user_id,
                "role": "assistant",
                "content": assistant_text,
            }
        ).execute()
