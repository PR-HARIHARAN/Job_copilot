from collections import OrderedDict
import hashlib
import threading
import time
import voyageai

VOYAGE_MODEL = "voyage-3-lite"

_CACHE_LOCK = threading.Lock()
_EMBEDDING_CACHE: OrderedDict[str, tuple[float, list[float]]] = OrderedDict()
_MAX_CACHE_ENTRIES = 512
_CACHE_TTL_SECONDS = 3600.0


def _cache_key(input_type: str, text: str, api_key: str) -> str:
    text_hash = hashlib.sha256(text[:8000].encode("utf-8")).hexdigest()
    key_hash = hashlib.sha256(api_key.encode("utf-8")).hexdigest()[:12]
    return f"{VOYAGE_MODEL}:{input_type}:{key_hash}:{text_hash}"


def invalidate_embedding_cache() -> None:
    """Clear in-memory content-hash embedding cache (e.g. after KB or resume edits)."""
    with _CACHE_LOCK:
        _EMBEDDING_CACHE.clear()


def _get_client(api_key: str | None = None) -> voyageai.Client:
    key = (api_key or "").strip()
    if not key:
        raise RuntimeError("Voyage AI API key is required. Add your key in Onboarding or Settings.")
    return voyageai.Client(api_key=key, timeout=20.0, max_retries=2)


def _embed_cached(text: str, input_type: str, api_key: str | None = None) -> list[float]:
    key = (api_key or "").strip()
    if not key:
        raise RuntimeError("Voyage AI API key is required. Add your key in Onboarding or Settings.")
    ckey = _cache_key(input_type, text, key)
    now = time.monotonic()

    with _CACHE_LOCK:
        cached = _EMBEDDING_CACHE.get(ckey)
        if cached is not None:
            ts, vec = cached
            if now - ts <= _CACHE_TTL_SECONDS:
                _EMBEDDING_CACHE.move_to_end(ckey)
                return list(vec)
            _EMBEDDING_CACHE.pop(ckey, None)

    client = _get_client(api_key=key)
    result = client.embed([text[:8000]], model=VOYAGE_MODEL, input_type=input_type)
    vec = list(result.embeddings[0])

    with _CACHE_LOCK:
        _EMBEDDING_CACHE[ckey] = (now, vec)
        _EMBEDDING_CACHE.move_to_end(ckey)
        while len(_EMBEDDING_CACHE) > _MAX_CACHE_ENTRIES:
            _EMBEDDING_CACHE.popitem(last=False)

    return list(vec)


def embed_document(text: str, api_key: str | None = None) -> list[float]:
    """Generate (or return cached) 512-dim Voyage AI embedding for a knowledge base document."""
    return _embed_cached(text, input_type="document", api_key=api_key)


def embed_query(text: str, api_key: str | None = None) -> list[float]:
    """Generate (or return cached) 512-dim Voyage AI embedding for a search query or JD."""
    return _embed_cached(text, input_type="query", api_key=api_key)
