from collections import deque
import hashlib
import random
import threading
import time
from typing import Callable, TypeVar

T = TypeVar("T")

_LOCK = threading.Lock()
_TOKEN_WINDOW: dict[str, deque[tuple[float, int]]] = {}
_WINDOW_SECONDS = 60.0

_MODEL_TPM_BUDGETS: dict[str, int] = {
    "openai/gpt-oss-120b": 6800,
    "openai/gpt-oss-20b": 12000,
    "llama-3.1-8b-instant": 18000,
    "llama-3.3-70b-versatile": 10000,
}


def _budget_for_model(model: str) -> int:
    clean = (model or "").strip().lower()
    for prefix, limit in _MODEL_TPM_BUDGETS.items():
        if prefix in clean:
            return limit
    return 7000


def _bucket_key(api_key: str, model: str) -> str:
    key_hash = hashlib.sha256((api_key or "anon").encode("utf-8")).hexdigest()[:12]
    return f"{key_hash}:{(model or 'default').strip().lower()}"


def acquire_groq_tpm_slot(
    api_key: str,
    model: str,
    estimated_tokens: int,
    *,
    max_wait_seconds: float = 20.0,
) -> float:
    """Shared rolling-window TPM throttle replacing fixed 12s sleeps. Returns seconds slept."""
    budget = _budget_for_model(model)
    tokens = max(250, min(int(estimated_tokens), budget))
    bkey = _bucket_key(api_key, model)
    slept = 0.0

    while True:
        wait_for = 0.0
        now = time.monotonic()
        cutoff = now - _WINDOW_SECONDS
        with _LOCK:
            dq = _TOKEN_WINDOW.setdefault(bkey, deque())
            while dq and dq[0][0] <= cutoff:
                dq.popleft()
            used = sum(tok for _, tok in dq)
            if used + tokens <= budget or not dq or slept >= max_wait_seconds:
                dq.append((now, tokens))
                return slept
            oldest_ts = dq[0][0]
            wait_for = max(0.2, min(max_wait_seconds - slept, (oldest_ts + _WINDOW_SECONDS) - now + 0.15))

        time.sleep(wait_for)
        slept += wait_for


def is_retryable_llm_error(exc: Exception) -> bool:
    status_code = getattr(exc, "status_code", None)
    if isinstance(status_code, int):
        return status_code in {408, 429} or 500 <= status_code < 600
    msg = str(exc).lower()
    return any(
        tok in msg
        for tok in ("429", "rate_limit", "rate limit", "too many requests", "timeout", "timed out", "502", "503", "504")
    )


def invoke_with_jitter_backoff(
    fn: Callable[[], T],
    *,
    max_retries: int = 2,
    base_delay: float = 1.2,
    max_delay: float = 15.0,
    on_retry: Callable[[], None] | None = None,
) -> tuple[T, int]:
    """Invoke an external LLM/API callable with bounded exponential backoff + jitter. Returns (result, retries)."""
    retries = 0
    while True:
        try:
            return fn(), retries
        except Exception as exc:
            if retries >= max_retries or not is_retryable_llm_error(exc):
                raise
            delay = min(max_delay, base_delay * (2**retries)) + random.uniform(0.1, 0.75)
            retries += 1
            if on_retry:
                on_retry()
            time.sleep(delay)
