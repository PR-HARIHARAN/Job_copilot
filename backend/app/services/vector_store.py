import logging
from typing import Any
import httpx

logger = logging.getLogger(__name__)


def _normalize_creds(url: str, token: str) -> tuple[str, str]:
    clean_url = (url or "").strip().rstrip("/")
    clean_token = (token or "").strip()
    if not clean_url or not clean_token:
        raise RuntimeError(
            "Upstash Vector credentials are not configured. Add UPSTASH_VECTOR_REST_URL and UPSTASH_VECTOR_REST_TOKEN in Settings."
        )
    return clean_url, clean_token


def _headers(token: str) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }


def is_vector_configured(url: str, token: str) -> bool:
    return bool((url or "").strip() and (token or "").strip())


def upsert_kb_vector(
    url: str,
    token: str,
    user_id: str,
    item_id: str,
    vector: list[float],
    metadata: dict[str, Any],
) -> None:
    """Upsert a Knowledge Base document vector and metadata into the user's Upstash namespace."""
    base_url, clean_token = _normalize_creds(url, token)
    payload = {
        "id": item_id,
        "vector": vector,
        "metadata": {
            "user_id": user_id,
            "title": metadata.get("title", ""),
            "category": metadata.get("category", "project"),
            "content": metadata.get("content", ""),
            "created_at": metadata.get("created_at", ""),
        },
    }
    resp = httpx.post(
        f"{base_url}/upsert/{user_id}",
        headers=_headers(clean_token),
        json=payload,
        timeout=20.0,
    )
    resp.raise_for_status()


def fetch_kb_vector(
    url: str,
    token: str,
    user_id: str,
    item_id: str,
) -> dict[str, Any] | None:
    """Fetch a single Knowledge Base item from the user's Upstash Vector namespace."""
    base_url, clean_token = _normalize_creds(url, token)
    resp = httpx.post(
        f"{base_url}/fetch/{user_id}",
        headers=_headers(clean_token),
        json={"ids": [item_id], "includeMetadata": True, "includeVectors": False},
        timeout=20.0,
    )
    resp.raise_for_status()
    result = resp.json().get("result") or []
    for entry in result:
        if entry and entry.get("id") == item_id:
            meta = entry.get("metadata") or {}
            return {
                "id": entry["id"],
                "title": meta.get("title", ""),
                "category": meta.get("category", "project"),
                "content": meta.get("content", ""),
                "created_at": meta.get("created_at", ""),
                "embedded": True,
            }
    return None


def list_kb_vectors(
    url: str,
    token: str,
    user_id: str,
    category_filter: str | None = None,
) -> list[dict[str, Any]]:
    """List Knowledge Base entries stored in the user's Upstash Vector namespace."""
    base_url, clean_token = _normalize_creds(url, token)
    items: list[dict[str, Any]] = []
    cursor = "0"

    for _ in range(50):
        resp = httpx.post(
            f"{base_url}/range/{user_id}",
            headers=_headers(clean_token),
            json={"cursor": cursor, "limit": 100, "includeMetadata": True, "includeVectors": False},
            timeout=20.0,
        )
        resp.raise_for_status()
        result = resp.json().get("result") or {}
        for vec in result.get("vectors") or []:
            meta = vec.get("metadata") or {}
            cat = meta.get("category", "project")
            if category_filter and cat != category_filter:
                continue
            items.append(
                {
                    "id": vec.get("id", ""),
                    "title": meta.get("title", ""),
                    "category": cat,
                    "content": meta.get("content", ""),
                    "created_at": meta.get("created_at", ""),
                    "embedded": True,
                }
            )
        next_cursor = result.get("nextCursor")
        if not next_cursor or next_cursor == "0" or next_cursor == cursor:
            break
        cursor = str(next_cursor)

    items.sort(key=lambda x: x.get("created_at") or "", reverse=True)
    return items


def query_kb_vectors(
    url: str,
    token: str,
    user_id: str,
    query_vector: list[float],
    top_k: int = 3,
    category_filter: str | None = None,
) -> list[dict[str, Any]]:
    """Semantic search over the user's Knowledge Base namespace in Upstash Vector."""
    if not is_vector_configured(url, token):
        return []
    base_url, clean_token = _normalize_creds(url, token)
    # Request extra candidates when filtering by category so top_k projects are still returned
    request_k = max(top_k * 4, 15) if category_filter else top_k
    resp = httpx.post(
        f"{base_url}/query/{user_id}",
        headers=_headers(clean_token),
        json={
            "vector": query_vector,
            "topK": request_k,
            "includeMetadata": True,
            "includeVectors": False,
        },
        timeout=20.0,
    )
    resp.raise_for_status()
    matches: list[dict[str, Any]] = []
    for entry in resp.json().get("result") or []:
        meta = entry.get("metadata") or {}
        cat = meta.get("category", "project")
        if category_filter and cat != category_filter:
            continue
        matches.append(
            {
                "id": entry.get("id", ""),
                "title": meta.get("title", ""),
                "category": cat,
                "content": meta.get("content", ""),
                "similarity": float(entry.get("score", 0.0)),
            }
        )
        if len(matches) >= top_k:
            break
    return matches


def delete_kb_vectors(
    url: str,
    token: str,
    user_id: str,
    item_ids: list[str],
) -> None:
    """Delete one or more Knowledge Base vectors from the user's Upstash namespace."""
    if not item_ids:
        return
    base_url, clean_token = _normalize_creds(url, token)
    resp = httpx.request(
        "DELETE",
        f"{base_url}/delete/{user_id}",
        headers=_headers(clean_token),
        json={"ids": item_ids},
        timeout=20.0,
    )
    resp.raise_for_status()
