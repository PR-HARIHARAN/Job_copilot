import logging
from typing import AsyncIterator, TypedDict
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_groq import ChatGroq
from langgraph.graph import END, StateGraph

from app.config import get_settings
from app.db import get_supabase
from app.services.embeddings import embed_query

logger = logging.getLogger(__name__)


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
    messages: list[BaseMessage]


def retrieve_context(state: ChatState) -> dict:
    """Node 1: Load job match, resume, draft answers, chat history, and top 3 KB matches."""
    supabase = get_supabase()
    settings = get_settings()
    user_id = state["user_id"]
    job_match_id = state["job_match_id"]

    job_resp = (
        supabase.table("job_matches")
        .select("*")
        .eq("id", job_match_id)
        .eq("user_id", user_id)
        .single()
        .execute()
    )
    job_match = job_resp.data or {}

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
    resume_parts = [profile_resume] if profile_resume else []
    for r in resumes_resp.data or []:
        if (r.get("extracted_text") or "").strip():
            tag = " [TAILORED FOR THIS JOB]" if r.get("job_match_id") == job_match_id else ""
            resume_parts.append(f"[{r['name']}{tag}]\n{r['extracted_text']}")
    resume_text = "\n\n".join(resume_parts)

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

    kb_chunks: list[dict] = []
    query_text = state.get("custom_question") or state["user_message"]
    try:
        if settings.VOYAGE_API_KEY and query_text:
            q_emb = embed_query(query_text)
            kb_resp = supabase.rpc(
                "match_kb_chunks",
                {
                    "query_embedding": q_emb,
                    "match_user_id": user_id,
                    "match_count": 3,
                },
            ).execute()
            kb_chunks = kb_resp.data or []
    except Exception as exc:
        logger.warning("KB semantic search failed in job_chat: %s", exc)

    return {
        "job_match": job_match,
        "resume_text": resume_text,
        "application_answers": answers,
        "kb_chunks": kb_chunks,
        "chat_history": chat_history,
    }


def prepare_messages(state: ChatState) -> dict:
    """Node 2: Build prompt with Resume + KB first (for caching), JD, and history."""
    job = state.get("job_match") or {}
    resume = state.get("resume_text") or "No resume provided."
    kb_chunks = state.get("kb_chunks") or []
    answers = state.get("application_answers") or []

    kb_text = (
        "\n\n".join(
            f"[{c.get('category', 'story').upper()}] {c.get('title', '')}: {c.get('content', '')}"
            for c in kb_chunks
        )
        if kb_chunks
        else "No matching knowledge base stories found."
    )

    answers_text = (
        "\n\n".join(
            f"Q: {a.get('question')}\nCurrent Draft: {a.get('final_answer') or a.get('draft_answer')}"
            for a in answers
        )
        if answers
        else "No pre-extracted questions for this posting."
    )

    missing_kw = ", ".join(job.get("missing_keywords") or [])

    system_prompt = (
        f"### CANDIDATE MASTER RESUME\n{resume}\n\n"
        f"### RELEVANT KNOWLEDGE BASE STORIES\n{kb_text}\n\n"
        f"### TARGET JOB DESCRIPTION\n"
        f"Company: {job.get('company', '')}\n"
        f"Role: {job.get('title', '')}\n"
        f"Match Score: {job.get('match_score', 0)}%\n"
        f"Missing ATS Keywords: {missing_kw}\n\n"
        f"{(job.get('jd_markdown') or '')[:6000]}\n\n"
        f"### EXISTING DRAFT ANSWERS\n{answers_text}\n\n"
        "### INSTRUCTIONS\n"
        "You are an expert career and application copilot. Help the candidate refine their application answers, "
        "weave in missing ATS keywords authentically using ONLY their real projects and stories from the Knowledge Base and saved resumes (never fabricate experience or metrics), "
        "or draft tailored responses to any custom application question they paste. Be concise, specific, and metric-driven."
    )

    lc_messages: list[BaseMessage] = [SystemMessage(content=system_prompt)]
    for turn in state.get("chat_history") or []:
        if turn["role"] == "user":
            lc_messages.append(HumanMessage(content=turn["content"]))
        else:
            lc_messages.append(AIMessage(content=turn["content"]))

    prompt_text = state["user_message"]
    if state.get("custom_question"):
        prompt_text = (
            f"Please draft a tailored answer for this custom application question:\n\n"
            f"\"{state['custom_question']}\"\n\n"
            f"{state['user_message']}".strip()
        )

    lc_messages.append(HumanMessage(content=prompt_text))
    return {"messages": lc_messages}


def build_job_chat_graph():
    """Compile the context-retrieval LangGraph for job chat."""
    graph = StateGraph(ChatState)
    graph.add_node("retrieve_context", retrieve_context)
    graph.add_node("prepare_messages", prepare_messages)
    graph.set_entry_point("retrieve_context")
    graph.add_edge("retrieve_context", "prepare_messages")
    graph.add_edge("prepare_messages", END)
    return graph.compile()


job_chat_graph = build_job_chat_graph()


async def stream_job_chat(
    user_id: str,
    job_match_id: str,
    user_message: str,
    custom_question: str | None = None,
) -> AsyncIterator[str]:
    """Run LangGraph context retrieval, stream Groq 120b response, and persist turns."""
    settings = get_settings()
    supabase = get_supabase()

    result = job_chat_graph.invoke(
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
            "messages": [],
        }
    )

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

    llm = ChatGroq(
        api_key=settings.GROQ_API_KEY,
        model="openai/gpt-oss-120b",
        temperature=0.3,
        streaming=True,
    )

    full_response = []
    async for chunk in llm.astream(result["messages"]):
        token = chunk.content
        if isinstance(token, str) and token:
            full_response.append(token)
            yield token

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
