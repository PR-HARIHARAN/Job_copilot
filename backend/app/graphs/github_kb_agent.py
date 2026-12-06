import logging
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable, TypedDict
import httpx
from langchain_core.messages import HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from langchain_groq import ChatGroq
from langgraph.graph import END, StateGraph
from pydantic import BaseModel, Field

from app.config import get_settings
from app.db import get_supabase
from app.services.embeddings import embed_document

logger = logging.getLogger(__name__)


class GitHubKBState(TypedDict):
    user_id: str
    github_username: str
    github_token: str
    selected_repos: list[dict]
    fetched_projects: list[dict]
    synthesized_items: list[dict]
    saved_items: list[dict]


class ProjectKBSynthesis(BaseModel):
    title: str = Field(description="Concise, clear project title.")
    architecture_summary: str = Field(
        description=(
            "Factual technical summary from the README: problem solved, tech stack, "
            "architecture, key features, and any metrics explicitly stated in the README."
        )
    )


def _emit(config: RunnableConfig | None, event: dict[str, Any]) -> None:
    if not config:
        return
    cb: Callable[[dict[str, Any]], None] | None = config.get("configurable", {}).get("emit")
    if cb:
        cb(event)


def _github_headers(token: str = "") -> dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "User-Agent": "JobCopilot-GitHub-KB-Agent",
    }
    if token.strip():
        headers["Authorization"] = f"Bearer {token.strip()}"
    return headers


def list_github_repos(username: str = "", token: str = "") -> tuple[str, list[dict]]:
    """Fetch public (and private if token provided) repositories for a GitHub user."""
    headers = _github_headers(token)
    resolved_username = username.strip()

    with httpx.Client(timeout=15.0, follow_redirects=True) as client:
        if token.strip():
            me_resp = client.get("https://api.github.com/user", headers=headers)
            if me_resp.status_code == 200:
                resolved_username = me_resp.json().get("login") or resolved_username
            repos_resp = client.get(
                "https://api.github.com/user/repos",
                headers=headers,
                params={"sort": "updated", "per_page": 40, "affiliation": "owner,collaborator"},
            )
        elif resolved_username:
            repos_resp = client.get(
                f"https://api.github.com/users/{resolved_username}/repos",
                headers=headers,
                params={"sort": "updated", "per_page": 40, "type": "owner"},
            )
        else:
            raise ValueError("Provide a GitHub username or connect your GitHub account.")

        if repos_resp.status_code >= 400:
            detail = repos_resp.text[:300]
            raise ValueError(f"GitHub API error ({repos_resp.status_code}): {detail}")

        raw_repos = repos_resp.json() or []

    repos = [
        {
            "id": r.get("id"),
            "name": r.get("name", ""),
            "full_name": r.get("full_name", ""),
            "html_url": r.get("html_url", ""),
            "description": r.get("description") or "",
            "language": r.get("language") or "",
            "topics": r.get("topics") or [],
            "stargazers_count": r.get("stargazers_count", 0),
            "private": bool(r.get("private", False)),
            "updated_at": r.get("updated_at") or "",
        }
        for r in raw_repos
        if not r.get("fork")
    ]
    return resolved_username, repos


def fetch_readmes(state: GitHubKBState, config: RunnableConfig) -> dict:
    """Node 1: Fetch README.md and language breakdown for each selected GitHub repository."""
    repos = state.get("selected_repos") or []
    token = state.get("github_token") or ""
    headers = _github_headers(token)
    raw_headers = {**headers, "Accept": "application/vnd.github.raw+json"}

    _emit(config, {
        "step": "fetch_readme",
        "status": "thinking",
        "message": f"Fetching READMEs for {len(repos)} selected repository(ies)...",
    })

    def _fetch_one(client: httpx.Client, repo: dict) -> dict | None:
        full_name = (repo.get("full_name") or "").strip()
        if not full_name:
            return None

        _emit(config, {
            "step": "fetch_readme",
            "status": "thinking",
            "repo": full_name,
            "message": f"Reading README & metadata for {full_name}...",
        })

        readme_text = ""
        try:
            r_resp = client.get(
                f"https://api.github.com/repos/{full_name}/readme",
                headers=raw_headers,
            )
            if r_resp.status_code == 200:
                readme_text = r_resp.text.strip()
        except Exception as exc:
            logger.warning("Failed to fetch README for %s: %s", full_name, exc)

        languages: list[str] = []
        try:
            l_resp = client.get(
                f"https://api.github.com/repos/{full_name}/languages",
                headers=headers,
            )
            if l_resp.status_code == 200 and isinstance(l_resp.json(), dict):
                languages = list(l_resp.json().keys())[:6]
        except Exception:
            pass

        _emit(config, {
            "step": "fetch_readme",
            "status": "done",
            "repo": full_name,
            "message": (
                f"Loaded {full_name} ({len(readme_text):,} chars README"
                f"{', ' + ', '.join(languages) if languages else ''})."
            ),
        })
        return {
            **repo,
            "readme_text": readme_text[:8000],
            "languages": languages,
        }

    fetched: list[dict] = []
    with httpx.Client(timeout=15.0, follow_redirects=True) as client:
        with ThreadPoolExecutor(max_workers=4) as pool:
            for item in pool.map(lambda r: _fetch_one(client, r), repos):
                if item:
                    fetched.append(item)

    return {"fetched_projects": fetched}


def synthesize_project_context(state: GitHubKBState, config: RunnableConfig) -> dict:
    """Node 2: Combine README + user-provided description into a structured KB project entry."""
    projects = state.get("fetched_projects") or []
    settings = get_settings()

    llm = (
        ChatGroq(
            api_key=settings.GROQ_API_KEY,
            model="openai/gpt-oss-20b",
            temperature=0.1,
        )
        if settings.GROQ_API_KEY
        else None
    )

    synthesized: list[dict] = []
    for proj in projects:
        full_name = proj.get("full_name", "")
        name = proj.get("name", full_name)
        html_url = proj.get("html_url", "")
        gh_desc = (proj.get("description") or "").strip()
        user_notes = (proj.get("user_notes") or "").strip()
        readme = (proj.get("readme_text") or "").strip()
        languages = proj.get("languages") or ([proj["language"]] if proj.get("language") else [])
        topics = proj.get("topics") or []

        _emit(config, {
            "step": "synthesize",
            "status": "thinking",
            "repo": full_name,
            "message": f"Synthesizing README + your description for {name}...",
        })

        title = name
        arch_summary = gh_desc or "Repository imported from GitHub."

        if llm and (readme or user_notes or gh_desc):
            try:
                structured = llm.with_structured_output(ProjectKBSynthesis)
                res: ProjectKBSynthesis = structured.invoke([
                    SystemMessage(
                        content=(
                            "You are a technical Knowledge Base curator. Summarize this GitHub project strictly from "
                            "its README, repo metadata, and the user's own description. NEVER fabricate metrics or features."
                        )
                    ),
                    HumanMessage(
                        content=(
                            f"Repository: {full_name}\n"
                            f"URL: {html_url}\n"
                            f"Languages: {', '.join(languages)}\n"
                            f"Topics: {', '.join(topics)}\n"
                            f"GitHub Description: {gh_desc}\n\n"
                            f"User's Description / Context:\n{user_notes or 'None provided'}\n\n"
                            f"README.md:\n{readme[:6500] or 'No README found.'}"
                        )
                    ),
                ])
                if res.title:
                    title = res.title
                if res.architecture_summary:
                    arch_summary = res.architecture_summary
            except Exception as exc:
                logger.warning("GitHub synthesis fallback for %s: %s", full_name, exc)
                if readme:
                    arch_summary = readme[:1200]

        # Store BOTH user-provided description and README synthesis clearly in KB content
        content_parts = []
        if user_notes:
            content_parts.append(f"User Context: {user_notes}")
        if arch_summary:
            content_parts.append(f"README & Architecture: {arch_summary}")
        if languages:
            content_parts.append(f"Tech Stack: {', '.join(languages)}")
        if html_url:
            content_parts.append(f"Repository: {html_url}")

        synthesized.append({
            "title": title,
            "category": "project",
            "content": "\n\n".join(content_parts),
            "full_name": full_name,
        })

        _emit(config, {
            "step": "synthesize",
            "status": "done",
            "repo": full_name,
            "message": f"Prepared KB entry: '{title}'.",
        })

    return {"synthesized_items": synthesized}


def embed_and_store_kb(state: GitHubKBState, config: RunnableConfig) -> dict:
    """Node 3: Embed each synthesized project via Voyage AI and store in knowledge_base_items."""
    items = state.get("synthesized_items") or []
    user_id = state["user_id"]
    settings = get_settings()
    supabase = get_supabase()

    saved: list[dict] = []
    for item in items:
        title = item["title"]
        content = item["content"]

        _emit(config, {
            "step": "store_kb",
            "status": "thinking",
            "message": f"Embedding '{title}' via Voyage AI & saving to Knowledge Base...",
        })

        embedding = None
        if settings.VOYAGE_API_KEY:
            try:
                embedding = embed_document(f"{title}\n{content}")
            except Exception as exc:
                logger.warning("Voyage embedding failed for %s: %s", title, exc)

        resp = (
            supabase.table("knowledge_base_items")
            .insert({
                "user_id": user_id,
                "title": title,
                "category": "project",
                "content": content,
                "embedding": embedding,
            })
            .execute()
        )
        if resp.data:
            row = resp.data[0]
            saved_row = {
                "id": row["id"],
                "title": row["title"],
                "category": row["category"],
                "content": row["content"],
                "created_at": row["created_at"],
                "embedded": row.get("embedding") is not None,
            }
            saved.append(saved_row)
            _emit(config, {
                "step": "store_kb",
                "status": "done",
                "item": saved_row,
                "message": f"Saved '{title}' to Knowledge Base ({'embedded' if saved_row['embedded'] else 'pending embedding'}).",
            })

    return {"saved_items": saved}


def build_github_kb_graph():
    """Compile the dedicated GitHub Project -> Knowledge Base LangGraph agent."""
    graph = StateGraph(GitHubKBState)
    graph.add_node("fetch_readmes", fetch_readmes)
    graph.add_node("synthesize_project_context", synthesize_project_context)
    graph.add_node("embed_and_store_kb", embed_and_store_kb)

    graph.set_entry_point("fetch_readmes")
    graph.add_edge("fetch_readmes", "synthesize_project_context")
    graph.add_edge("synthesize_project_context", "embed_and_store_kb")
    graph.add_edge("embed_and_store_kb", END)
    return graph.compile()


github_kb_graph = build_github_kb_graph()
