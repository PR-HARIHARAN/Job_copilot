import threading
import time
from collections import deque
from fastapi import Depends, HTTPException, Request, status

_MAX_KEYS = 4096
_lock = threading.Lock()
_windows: dict[str, deque[float]] = {}


def get_client_ip(request: Request) -> str:
    forwarded = (request.headers.get("x-forwarded-for") or "").strip()
    if forwarded:
        first = forwarded.split(",")[0].strip()
        if first:
            return first[:64]
    if request.client and request.client.host:
        return request.client.host[:64]
    return "unknown"


def check_rate_limit(key: str, limit: int, window_seconds: int) -> None:
    now = time.monotonic()
    cutoff = now - window_seconds
    with _lock:
        if len(_windows) >= _MAX_KEYS and key not in _windows:
            stale = [k for k, dq in _windows.items() if not dq or dq[-1] <= cutoff]
            for k in stale:
                _windows.pop(k, None)
            if len(_windows) >= _MAX_KEYS:
                _windows.clear()

        dq = _windows.setdefault(key, deque())
        while dq and dq[0] <= cutoff:
            dq.popleft()
        if len(dq) >= limit:
            retry_after = max(1, int(window_seconds - (now - dq[0])) + 1)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Rate limit exceeded. Please wait briefly before retrying.",
                headers={"Retry-After": str(retry_after)},
            )
        dq.append(now)


def rate_limit_ip(bucket: str, limit: int, window_seconds: int = 60):
    """FastAPI dependency enforcing an IP-based request ceiling."""
    async def _dep(request: Request) -> None:
        ip = get_client_ip(request)
        check_rate_limit(f"{bucket}:ip:{ip}", limit, window_seconds)

    return Depends(_dep)


def enforce_user_rate_limit(
    request: Request,
    user_id: str,
    bucket: str,
    user_limit: int,
    window_seconds: int = 60,
    ip_limit: int | None = None,
) -> None:
    """Apply both per-user and per-IP rate limits inside authenticated endpoints."""
    check_rate_limit(f"{bucket}:user:{user_id}", user_limit, window_seconds)
    ip = get_client_ip(request)
    check_rate_limit(
        f"{bucket}:ip:{ip}",
        ip_limit if ip_limit is not None else max(user_limit * 2, user_limit + 5),
        window_seconds,
    )
