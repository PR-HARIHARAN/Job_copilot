import asyncio
import hashlib
import time
from functools import lru_cache
from fastapi import Header, HTTPException, status
from supabase import Client, create_client
from app.config import get_settings

_TOKEN_CACHE_TTL_SEC = 60.0
_TOKEN_CACHE_MAX_SIZE = 512
_token_cache: dict[str, tuple[str, float]] = {}


@lru_cache
def get_supabase() -> Client:
    """Return a cached Supabase service-role client."""
    settings = get_settings()
    if not settings.SUPABASE_URL or not settings.SUPABASE_SERVICE_ROLE_KEY:
        raise RuntimeError("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set")
    return create_client(settings.SUPABASE_URL, settings.SUPABASE_SERVICE_ROLE_KEY)


async def get_current_user_id(authorization: str | None = Header(default=None)) -> str:
    """Validate Supabase Bearer JWT without blocking the event loop (with 60s TTL cache)."""
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Authorization header",
        )
    token = authorization.removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Empty bearer token",
        )

    now = time.monotonic()
    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    cached = _token_cache.get(token_hash)
    if cached and cached[1] > now:
        return cached[0]

    try:
        supabase = get_supabase()
        user_resp = await asyncio.to_thread(supabase.auth.get_user, token)
        if not user_resp or not user_resp.user:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid or expired token",
            )
        user_id = str(user_resp.user.id)
        if len(_token_cache) >= _TOKEN_CACHE_MAX_SIZE:
            expired = [k for k, (_, exp) in _token_cache.items() if exp <= now]
            for k in expired:
                _token_cache.pop(k, None)
            if len(_token_cache) >= _TOKEN_CACHE_MAX_SIZE:
                _token_cache.clear()
        _token_cache[token_hash] = (user_id, now + _TOKEN_CACHE_TTL_SEC)
        return user_id
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Authentication failed: {exc}",
        ) from exc
