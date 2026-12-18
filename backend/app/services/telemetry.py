import logging
import time
from typing import Any

logger = logging.getLogger("app.telemetry")


def extract_token_usage(ai_message: Any) -> tuple[int, int]:
    """Safely extract (input_tokens, output_tokens) from LangChain AIMessage metadata."""
    if ai_message is None:
        return 0, 0
    usage = getattr(ai_message, "usage_metadata", None)
    if isinstance(usage, dict):
        return int(usage.get("input_tokens") or 0), int(usage.get("output_tokens") or 0)
    resp_meta = getattr(ai_message, "response_metadata", None)
    if isinstance(resp_meta, dict):
        tok = resp_meta.get("token_usage") or resp_meta.get("usage") or {}
        if isinstance(tok, dict):
            return int(tok.get("prompt_tokens") or tok.get("input_tokens") or 0), int(
                tok.get("completion_tokens") or tok.get("output_tokens") or 0
            )
    return 0, 0


def log_node_metric(
    *,
    graph: str,
    node: str,
    user_id: str,
    duration_ms: float,
    outcome: str = "ok",
    run_id: str = "",
    retries: int = 0,
    input_tokens: int = 0,
    output_tokens: int = 0,
    model: str = "",
    cache_hit: bool | None = None,
) -> None:
    """Emit structured node/external-call telemetry without logging resumes, keys, JDs, or prompts."""
    parts = [
        f"graph={graph}",
        f"node={node}",
        f"user_id={user_id}",
        f"duration_ms={round(duration_ms, 1)}",
        f"outcome={outcome}",
        f"retries={retries}",
    ]
    if run_id:
        parts.append(f"run_id={run_id}")
    if model:
        parts.append(f"model={model}")
    if input_tokens or output_tokens:
        parts.append(f"tokens_in={input_tokens}")
        parts.append(f"tokens_out={output_tokens}")
    if cache_hit is not None:
        parts.append(f"cache_hit={str(cache_hit).lower()}")
    logger.info("telemetry %s", " ".join(parts))


class NodeTimer:
    """Context helper measuring node duration cleanly."""

    def __init__(self, graph: str, node: str, user_id: str, run_id: str = "") -> None:
        self.graph = graph
        self.node = node
        self.user_id = user_id
        self.run_id = run_id
        self.start = time.monotonic()
        self.retries = 0
        self.input_tokens = 0
        self.output_tokens = 0
        self.model = ""
        self.cache_hit: bool | None = None

    def finish(self, outcome: str = "ok") -> None:
        elapsed_ms = (time.monotonic() - self.start) * 1000.0
        log_node_metric(
            graph=self.graph,
            node=self.node,
            user_id=self.user_id,
            duration_ms=elapsed_ms,
            outcome=outcome,
            run_id=self.run_id,
            retries=self.retries,
            input_tokens=self.input_tokens,
            output_tokens=self.output_tokens,
            model=self.model,
            cache_hit=self.cache_hit,
        )
