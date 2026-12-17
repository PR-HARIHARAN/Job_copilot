import asyncio
import errno
import hashlib
import logging
import threading
import time
from typing import Any

import httpx
from fastapi import Header, HTTPException, status
from supabase import Client, ClientOptions, create_client

from app.config import get_settings

logger = logging.getLogger(__name__)

_TOKEN_CACHE_TTL_SEC = 60.0
_TOKEN_CACHE_MAX_SIZE = 512
_token_cache: dict[str, tuple[str, float]] = {}
_token_locks: dict[str, asyncio.Lock] = {}

_thread_local = threading.local()
_auth_async_client: httpx.AsyncClient | None = None
_auth_client_loop: asyncio.AbstractEventLoop | None = None


def _build_sync_supabase_http_client() -> httpx.Client:
    return httpx.Client(
        http2=False,
        timeout=httpx.Timeout(20.0, connect=5.0),
        limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
    )


def get_supabase() -> Client:
    """Return a thread-local Supabase service-role client (avoids cross-thread httpx socket races)."""
    client: Client | None = getattr(_thread_local, "supabase_client", None)
    if client is not None:
        return client
    settings = get_settings()
    if not settings.SUPABASE_URL or not settings.SUPABASE_SERVICE_ROLE_KEY:
        raise RuntimeError("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set")
    options = ClientOptions(httpx_client=_build_sync_supabase_http_client())
    client = create_client(
        settings.SUPABASE_URL,
        settings.SUPABASE_SERVICE_ROLE_KEY,
        options=options,
    )
    _thread_local.supabase_client = client
    return client


def _get_auth_async_client() -> httpx.AsyncClient:
    global _auth_async_client, _auth_client_loop
    loop = asyncio.get_running_loop()
    if (
        _auth_async_client is None
        or _auth_async_client.is_closed
        or _auth_client_loop is not loop
    ):
        _auth_async_client = httpx.AsyncClient(
            http2=False,
            timeout=httpx.Timeout(10.0, connect=5.0),
            limits=httpx.Limits(max_connections=32, max_keepalive_connections=16),
        )
        _auth_client_loop = loop
    return _auth_async_client


async def _fetch_supabase_user_id(token: str) -> str:
    settings = get_settings()
    if not settings.SUPABASE_URL or not settings.SUPABASE_SERVICE_ROLE_KEY:
        raise RuntimeError("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set")

    url = f"{settings.SUPABASE_URL.rstrip('/')}/auth/v1/user"
    headers = {
        "apikey": settings.SUPABASE_SERVICE_ROLE_KEY,
        "Authorization": f"Bearer {token}",
    }

    last_exc: Exception | None = None
    for attempt in range(3):
        try:
            client = _get_auth_async_client()
            resp = await client.get(url, headers=headers)
            if resp.status_code in (401, 403):
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Invalid or expired token",
                )
            if resp.status_code >= 500:
                last_exc = RuntimeError(f"Supabase Auth HTTP {resp.status_code}")
                if attempt < 2:
                    await asyncio.sleep(0.15 * (attempt + 1))
                    continue
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Authentication service temporarily unavailable. Please retry.",
                )
            if resp.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Invalid or expired token",
                )
            data: dict[str, Any] = resp.json() if resp.content else {}
            user_id = str(data.get("id") or "")
            if not user_id:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="Invalid or expired token",
                )
            return user_id
        except HTTPException:
            raise
        except (httpx.TransportError, OSError) as exc:
            last_exc = exc
            is_transient = isinstance(exc, (httpx.TransportError, TimeoutError)) or (
                getattr(exc, "errno", None) in (errno.EAGAIN, errno.EWOULDBLOCK, errno.EINTR)
            )
            if is_transient and attempt < 2:
                await asyncio.sleep(0.15 * (attempt + 1))
                continue
            logger.warning("Transient Supabase auth error after retries: %s", exc)
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Authentication service temporarily busy. Please retry.",
            ) from exc

    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail=f"Authentication temporarily unavailable: {last_exc}",
    )


async def get_current_user_id(authorization: str | None = Header(default=None)) -> str:
    """Validate Supabase Bearer JWT without blocking the event loop (singleflight + 60s TTL cache)."""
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

    lock = _token_locks.get(token_hash)
    if lock is None:
        if len(_token_locks) > _TOKEN_CACHE_MAX_SIZE:
            _token_locks.clear()
        lock = asyncio.Lock()
        _token_locks[token_hash] = lock

    async with lock:
        now = time.monotonic()
        cached = _token_cache.get(token_hash)
        if cached and cached[1] > now:
            return cached[0]

        try:
            user_id = await _fetch_supabase_user_id(token)
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"Authentication failed: {exc}",
            ) from exc

        if len(_token_cache) >= _TOKEN_CACHE_MAX_SIZE:
            expired = [k for k, (_, exp) in _token_cache.items() if exp <= now]
            for k in expired:
                _token_cache.pop(k, None)
            if len(_token_cache) >= _TOKEN_CACHE_MAX_SIZE:
                _token_cache.clear()
        _token_cache[token_hash] = (user_id, now + _TOKEN_CACHE_TTL_SEC)
        return user_id
