import asyncio
import json
import logging
import os
import socket
import threading
import time
import uuid
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from functools import cache
from typing import Any

from app.config import get_settings
from app.db import get_supabase
from app.services.llm_throttle import CapacityWait

logger = logging.getLogger(__name__)

_TERMINAL_STATUSES = {"succeeded", "failed", "cancelled"}
_TERMINAL_EVENT_STEPS = {"complete", "error", "cancelled"}

_SUBSCRIBER_LOCK = threading.Lock()
_SUBSCRIBER_WAITERS: dict[str, set[tuple[asyncio.AbstractEventLoop, asyncio.Event]]] = {}


class LeaseLost(RuntimeError):
    """Another worker has reclaimed this attempt."""


def _published_result(row: dict) -> dict:
    result = row.get("result") or {}
    return {key: result[key] for key in ("jobs_found", "job_ids", "email_status") if key in result}


def public_run(row: dict) -> dict:
    if "_scoring_checkpoint" in (row.get("result") or {}):
        return {**row, "result": {k: v for k, v in row["result"].items() if k != "_scoring_checkpoint"}}
    if "_search_checkpoint" in (row.get("result") or {}):
        return {**row, "result": _published_result(row), "can_resume": (
            row.get("status") == "failed" and not row.get("cancel_requested")
            and str(row.get("idempotency_key", "")).startswith("search-plan:")
        )}
    return row


class RunCancelledError(RuntimeError):
    """Raised cleanly when a workflow run is cancelled by the user."""


class RunDeadlineExceededError(RuntimeError):
    """Raised cleanly when a workflow run exceeds its execution deadline."""


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _now_iso() -> str:
    return _now_utc().isoformat()


def _parse_iso(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except ValueError:
        return None


def _sanitize_error_message(exc: Exception) -> str:
    if isinstance(exc, (ValueError, RunCancelledError, RunDeadlineExceededError)):
        return str(exc)[:400]
    msg = str(exc).strip()
    if msg and len(msg) <= 220 and "traceback" not in msg.lower():
        return msg
    return "Workflow interrupted or failed. Check your API keys and logs."


def register_run_waiter(run_id: str, loop: asyncio.AbstractEventLoop) -> asyncio.Event:
    ev = asyncio.Event()
    with _SUBSCRIBER_LOCK:
        _SUBSCRIBER_WAITERS.setdefault(run_id, set()).add((loop, ev))
    return ev


def unregister_run_waiter(run_id: str, loop: asyncio.AbstractEventLoop, ev: asyncio.Event) -> None:
    with _SUBSCRIBER_LOCK:
        waiters = _SUBSCRIBER_WAITERS.get(run_id)
        if not waiters:
            return
        waiters.discard((loop, ev))
        if not waiters:
            _SUBSCRIBER_WAITERS.pop(run_id, None)


def notify_run_waiters(run_id: str) -> None:
    with _SUBSCRIBER_LOCK:
        waiters = list(_SUBSCRIBER_WAITERS.get(run_id) or ())
    for loop, ev in waiters:
        try:
            loop.call_soon_threadsafe(ev.set)
        except RuntimeError:
            pass


def _is_unique_violation(exc: Exception) -> bool:
    text = str(exc).lower()
    return "23505" in text or "duplicate key" in text or "unique constraint" in text


class RunInputConflict(ValueError):
    """A different request already occupies this run or idempotency key."""


def _normalized_payload(payload: dict | None) -> dict:
    data = dict(payload or {})
    if "channels" in data:
        data["channels"] = sorted(set(data["channels"]))
    return data


def enqueue_or_get_run(
    *,
    user_id: str,
    workflow_type: str,
    payload: dict[str, Any] | None = None,
    idempotency_key: str = "",
    active_dedup_key: str = "",
    trigger_source: str = "user",
    max_attempts: int = 3,
    deadline_seconds: int = 900,
) -> tuple[dict[str, Any], bool]:
    """Create a durable workflow_runs row or reuse matching active/idempotent run."""
    supabase = get_supabase()
    clean_idemp = (idempotency_key or "").strip()[:200]
    clean_dedup = (active_dedup_key or "").strip()[:200]

    def reuse(existing: dict):
        if (existing["workflow_type"] != workflow_type
                or _normalized_payload(existing.get("payload")) != _normalized_payload(payload)):
            raise RunInputConflict(
                "A different request already uses this run. Your changes were not submitted. "
                "Wait for the active task to finish, then submit again with a new request ID."
            )
        return public_run(existing), False

    # 1. Reuse existing non-cancelled idempotent run (e.g., same UTC day cron trigger)
    if clean_idemp:
        existing_idemp = (
            supabase.table("workflow_runs")
            .select("*")
            .eq("user_id", user_id)
            .eq("workflow_type", workflow_type)
            .eq("idempotency_key", clean_idemp)
            .neq("status", "cancelled")
            .limit(1)
            .execute()
            .data
            or []
        )
        if existing_idemp:
            return reuse(existing_idemp[0])

    # 2. Reuse already-queued/running run matching active_dedup_key (per-user lock)
    if clean_dedup:
        existing_active = (
            supabase.table("workflow_runs")
            .select("*")
            .eq("user_id", user_id)
            .eq("active_dedup_key", clean_dedup)
            .in_("status", ["queued", "running"])
            .limit(1)
            .execute()
            .data
            or []
        )
        if existing_active:
            return reuse(existing_active[0])

    run_id = str(uuid.uuid4())
    now = _now_utc()
    row_payload = {
        "id": run_id,
        "user_id": user_id,
        "workflow_type": workflow_type,
        "status": "queued",
        "idempotency_key": clean_idemp or f"{workflow_type}:{run_id}",
        "active_dedup_key": clean_dedup,
        "trigger_source": trigger_source,
        "payload": payload or {},
        "attempt_count": 0,
        "max_attempts": max(1, min(int(max_attempts), 5)),
        "deadline_at": (now + timedelta(seconds=max(60, int(deadline_seconds)))).isoformat(),
        "cancel_requested": False,
    }

    try:
        inserted = supabase.table("workflow_runs").insert(row_payload).execute()
        row = (inserted.data or [row_payload])[0]
        return row, True
    except Exception as exc:
        if not _is_unique_violation(exc):
            raise

        # Database unique constraint won the race: fetch the existing winner cleanly
        if clean_dedup:
            winner = (
                supabase.table("workflow_runs")
                .select("*")
                .eq("user_id", user_id)
                .eq("active_dedup_key", clean_dedup)
                .in_("status", ["queued", "running"])
                .limit(1)
                .execute()
                .data
                or []
            )
            if winner:
                return reuse(winner[0])

        if clean_idemp:
            winner = (
                supabase.table("workflow_runs")
                .select("*")
                .eq("user_id", user_id)
                .eq("workflow_type", workflow_type)
                .eq("idempotency_key", clean_idemp)
                .neq("status", "cancelled")
                .limit(1)
                .execute()
                .data
                or []
            )
            if winner:
                return reuse(winner[0])
        raise


def get_run(run_id: str, user_id: str) -> dict[str, Any] | None:
    supabase = get_supabase()
    rows = (
        supabase.table("workflow_runs")
        .select("*")
        .eq("id", run_id)
        .eq("user_id", user_id)
        .limit(1)
        .execute()
        .data
        or []
    )
    return public_run(rows[0]) if rows else None


def list_user_runs(user_id: str, workflow_type: str | None = None, limit: int = 20, *, active_only: bool = False) -> list[dict[str, Any]]:
    supabase = get_supabase()
    query = (
        supabase.table("workflow_runs")
        .select("*")
        .eq("user_id", user_id)
        .order("created_at", desc=True)
        .limit(max(1, min(limit, 50)))
    )
    if active_only:
        query = query.in_("status", ["queued", "running"])
    if workflow_type:
        query = query.eq("workflow_type", workflow_type)
    return [public_run(row) for row in query.execute().data or []]


def append_run_event(
    run_id: str,
    user_id: str,
    event_type: str,
    payload: dict[str, Any],
) -> dict[str, Any] | None:
    cfg = get_settings()
    supabase = get_supabase()
    enriched = dict(payload or {})
    enriched["run_id"] = str(run_id)
    if "step" not in enriched:
        enriched["step"] = event_type

    inserted_row: dict[str, Any] | None = None
    try:
        rpc_res = supabase.rpc(
            "append_workflow_run_event",
            {
                "p_run_id": str(run_id),
                "p_user_id": str(user_id),
                "p_event_type": str(event_type)[:64],
                "p_payload": enriched,
                "p_max_events": int(cfg.MAX_RUN_EVENTS_PER_RUN),
            },
        ).execute()
        data = rpc_res.data or []
        if isinstance(data, list) and data:
            inserted_row = data[0]
        elif isinstance(data, dict):
            inserted_row = data
    except Exception as exc:
        logger.debug("append_workflow_run_event RPC unavailable (%s); using table insert.", exc)
        try:
            ins = (
                supabase.table("workflow_run_events")
                .insert(
                    {
                        "run_id": str(run_id),
                        "user_id": str(user_id),
                        "event_type": str(event_type)[:64],
                        "payload": enriched,
                    }
                )
                .execute()
            )
            if ins.data:
                inserted_row = ins.data[0]
        except Exception as inner_exc:
            logger.warning("Failed persisting run event for %s: %s", run_id, inner_exc)

    notify_run_waiters(str(run_id))
    return inserted_row


def list_run_events(
    run_id: str,
    user_id: str,
    after_id: int = 0,
    limit: int = 50,
) -> list[dict[str, Any]]:
    supabase = get_supabase()
    return (
        supabase.table("workflow_run_events")
        .select("id, run_id, event_type, payload, created_at")
        .eq("run_id", str(run_id))
        .eq("user_id", str(user_id))
        .gt("id", max(0, int(after_id)))
        .order("id", desc=False)
        .limit(max(1, min(limit, 200)))
        .execute()
        .data
        or []
    )


def cancel_run(run_id: str, user_id: str) -> dict[str, Any] | None:
    supabase = get_supabase()
    # Only a running worker can stop its own work. Queued runs can be cancelled
    # immediately. Retry a lost status race without mutating a finished row.
    for status in ("running", "queued", "running"):
        now = _now_iso()
        values = {"cancel_requested": True, "updated_at": now}
        if status == "queued":
            values.update(status="cancelled", result={}, error="Cancelled by user.", finished_at=now)
        updated = (supabase.table("workflow_runs").update(values)
                   .eq("id", run_id).eq("user_id", user_id).eq("status", status)
                   .execute().data or [])
        if not updated:
            continue
        if status == "queued":
            append_run_event(
                run_id, user_id, "cancelled",
                {"step": "cancelled", "status": "error", "message": "Run cancelled by user.",
                 "attempt": updated[0].get("attempt_count")},
            )
        return public_run(updated[0])
    return get_run(run_id, user_id)


def claim_next_run(worker_id: str, lease_seconds: int = 60) -> dict[str, Any] | None:
    supabase = get_supabase()
    try:
        res = supabase.rpc(
            "claim_next_workflow_run",
            {"p_worker_id": worker_id, "p_lease_seconds": int(lease_seconds)},
        ).execute()
        rows = res.data or []
        if isinstance(rows, list) and rows:
            return rows[0]
        if isinstance(rows, dict) and rows.get("id"):
            return rows
    except Exception as exc:
        logger.warning("claim_next_workflow_run RPC failed: %s", exc)
    return None


def renew_run_lease(
    run_id: str,
    worker_id: str,
    lease_seconds: int = 60,
) -> tuple[bool, bool, bool]:
    """Renew worker lease. Returns (lease_ok, cancel_requested, deadline_exceeded)."""
    supabase = get_supabase()
    now = _now_utc()
    new_lease = (now + timedelta(seconds=max(15, int(lease_seconds)))).isoformat()
    try:
        res = (
            supabase.table("workflow_runs")
            .update({"leased_until": new_lease, "heartbeat_at": now.isoformat(), "updated_at": now.isoformat()})
            .eq("id", run_id)
            .eq("lease_owner", worker_id)
            .eq("status", "running")
            .execute()
        )
        rows = res.data or []
        if not rows:
            return False, False, False
        row = rows[0]
        cancel_req = bool(row.get("cancel_requested"))
        deadline = _parse_iso(row.get("deadline_at"))
        deadline_exceeded = bool(deadline and now >= deadline)
        return True, cancel_req, deadline_exceeded
    except Exception as exc:
        logger.warning("Lease renewal failed for run %s: %s", run_id, exc)
        return True, False, False


def _update_attempt(run: dict, values: dict) -> None:
    # A stale worker must never replace a newer attempt's progress or terminal result.
    query = (get_supabase().table("workflow_runs").update(values)
             .eq("id", str(run["id"])).eq("user_id", str(run["user_id"]))
             .eq("status", "running").eq("lease_owner", run["lease_owner"])
             .eq("attempt_count", run["attempt_count"]))
    # Cancellation can arrive between heartbeats. Check it atomically with the write.
    if values.get("status") != "cancelled":
        query = query.eq("cancel_requested", False)
    rows = query.select("id").execute().data
    if not rows:
        current = get_run(str(run["id"]), str(run["user_id"]))
        if (current and current["status"] == "running" and current["cancel_requested"]
                and current["lease_owner"] == run["lease_owner"]
                and current["attempt_count"] == run["attempt_count"]):
            raise RunCancelledError("Run cancelled by user.")
        raise LeaseLost("Run is no longer owned by this attempt.")


def _mark_run_succeeded(run: dict, result: dict[str, Any], complete_event: dict[str, Any]) -> None:
    run_id, user_id = str(run["id"]), str(run["user_id"])
    now_iso = _now_iso()
    _update_attempt(
        run,
        {
            "status": "succeeded",
            "result": result,
            "error": "",
            "leased_until": None,
            "finished_at": now_iso,
            "updated_at": now_iso,
        }
    )
    append_run_event(run_id, user_id, "complete", {**complete_event, "attempt": run.get("attempt_count")})


def _mark_run_cancelled(run: dict, message: str = "Cancelled by user.") -> None:
    run_id, user_id = str(run["id"]), str(run["user_id"])
    now_iso = _now_iso()
    _update_attempt(
        run,
        {
            "status": "cancelled",
            "result": {},
            "error": message,
            "leased_until": None,
            "finished_at": now_iso,
            "updated_at": now_iso,
        }
    )
    append_run_event(
        run_id,
        user_id,
        "cancelled",
        {"step": "cancelled", "status": "error", "message": message, "attempt": run.get("attempt_count")},
    )


def retry_scoring(user_id: str, run_id: str, group: str, attempt: int) -> bool:
    """Atomically resume only the requested batch without re-sending a completed digest."""
    from app.services.search_checkpoint import encode_checkpoint, restore_checkpoint

    db = get_supabase()
    def owned(query):
        return (query.eq("user_id", user_id).eq("id", run_id).eq("workflow_type", "daily_pipeline")
                .eq("status", "succeeded").eq("attempt_count", attempt).eq("cancel_requested", False))

    rows = owned(db.table("workflow_runs").select("*")).limit(1).execute().data
    if not rows or group not in ("failed", "deferred"):
        return False
    run = rows[0]
    token = (run.get("result") or {}).get("_scoring_checkpoint")
    if not token:
        return False
    profile = {}
    state = restore_checkpoint({**run, "result": {"_search_checkpoint": token}}, profile)
    backlog = state["scoring_backlog"]
    selected = [job for job in backlog if job["scoring"] == group][:5]
    if not selected:
        return False
    state.update(user_profile=profile, jobs_to_analyze=selected,
                 scoring_backlog=[job for job in backlog if job not in selected])
    now = _now_utc()
    updated = owned(db.table("workflow_runs").update({
        "status": "queued", "error": "", "finished_at": None, "heartbeat_at": None,
        "lease_owner": "", "leased_until": None, "updated_at": now.isoformat(),
        "deadline_at": (now + timedelta(minutes=15)).isoformat(),
        "max_attempts": max(attempt + 1, run["max_attempts"]),
        "result": encode_checkpoint(run, "analyze_and_draft", state),
    })).select("id").execute().data
    return bool(updated)


def resume_chat_search(user_id: str, proposal_id: str, run_id: str, attempt: int) -> str:
    """Requeue only the observed failed attempt of an approved interactive search."""
    from app.services.search_checkpoint import restore_checkpoint

    db = get_supabase()

    def owned(query):
        return (query.eq("user_id", user_id).eq("id", run_id).eq("workflow_type", "daily_pipeline")
                .eq("idempotency_key", f"search-plan:{proposal_id}"))

    rows = owned(db.table("workflow_runs").select("*")).limit(1).execute().data
    if not rows:
        return "unavailable"
    run = rows[0]
    if run["status"] != "failed" or run.get("cancel_requested"):
        return "cancelled" if run.get("cancel_requested") else run["status"]
    if run["attempt_count"] != attempt:
        return "changed"
    try:
        restored = restore_checkpoint(run, {})
    except ValueError:
        return "unavailable"
    if not restored:
        return "unavailable"
    now = _now_utc()
    updated = (owned(db.table("workflow_runs").update({
        "status": "queued", "error": "", "finished_at": None, "heartbeat_at": None,
        "lease_owner": "", "leased_until": None, "updated_at": now.isoformat(),
        "deadline_at": (now + timedelta(minutes=15)).isoformat(),
        "max_attempts": max(attempt + 1, run["max_attempts"]),
    })).eq("status", "failed").eq("attempt_count", attempt).eq("cancel_requested", False)
        .select("id").execute().data)
    return "queued" if updated else "changed"


def _mark_run_failed_or_retry(run: dict[str, Any], exc: Exception) -> None:
    run_id = str(run["id"])
    user_id = str(run["user_id"])
    attempts = int(run.get("attempt_count") or 1)
    max_attempts = int(run.get("max_attempts") or 3)
    deadline = _parse_iso(run.get("deadline_at"))
    now = _now_utc()
    deadline_hit = isinstance(exc, RunDeadlineExceededError) or (deadline is not None and now >= deadline)
    if isinstance(exc, CapacityWait) and run.get("workflow_type") == "daily_pipeline":
        eligible = now + timedelta(seconds=exc.seconds)
        if deadline and eligible >= deadline:
            deadline_hit = True
        else:
            # The claim RPC ignores queued rows until leased_until. Preserve the
            # encrypted checkpoint and retry allowance. The deadline remains fixed.
            _update_attempt(run, {
                "status": "queued", "lease_owner": "", "leased_until": eligible.isoformat(),
                "max_attempts": max_attempts + 1, "error": "", "updated_at": now.isoformat(),
            })
            append_run_event(run_id, user_id, "retry", {
                "step": "retry", "status": "retrying", "retry_seconds": exc.seconds, "attempt": attempts,
                "message": f"Waiting {exc.seconds}s for model capacity. Progress saved.",
            })
            return
    non_retryable = isinstance(exc, ValueError) or deadline_hit or attempts >= max_attempts
    safe_msg = _sanitize_error_message(exc)

    if non_retryable:
        published = _published_result(run)
        if published.get("email_status") == "pending":
            published["email_status"] = "error"
        _update_attempt(
            run,
            {
                "status": "failed",
                # Leave the latest encrypted checkpoint in place, not this worker's initial snapshot.
                **({} if run.get("workflow_type") == "daily_pipeline"
                    and str(run.get("idempotency_key", "")).startswith("search-plan:") else {"result": published}),
                "error": safe_msg,
                "leased_until": None,
                "finished_at": now.isoformat(),
                "updated_at": now.isoformat(),
            }
        )
        append_run_event(
            run_id,
            user_id,
            "error",
            {"step": "error", "status": "error", "message": safe_msg, "attempt": attempts},
        )
    else:
        _update_attempt(
            run,
            {
                "status": "queued",
                "error": safe_msg,
                "leased_until": None,
                "lease_owner": "",
                "updated_at": now.isoformat(),
            }
        )
        append_run_event(
            run_id,
            user_id,
            "retry",
            {
                "step": "plan",
                "status": "thinking", "attempt": attempts,
                "message": f"Interrupted ({safe_msg}); queued retry ({attempts}/{max_attempts})...",
            },
        )


def _load_profile(user_id: str) -> dict[str, Any]:
    supabase = get_supabase()
    resp = (
        supabase.table("user_profiles")
        .select("*")
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )
    rows = resp.data or []
    if not rows:
        raise ValueError("User profile not found. Complete onboarding first.")
    return rows[0]


def _run_workflow_dispatch(
    run: dict[str, Any],
    emit: Any,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Execute the underlying LangGraph workflow for a claimed run and return (result, terminal_event)."""
    workflow_type = run["workflow_type"]
    user_id = str(run["user_id"])
    run_id = str(run["id"])
    payload = run.get("payload") or {}
    idempotency_key = str(run.get("idempotency_key") or run_id)

    if workflow_type in {"daily_pipeline", "manual_job"}:
        from app.services.user_keys import get_effective_keys

        # Keep secrets out of graph state, persistence and cross-run caches.
        config = {"configurable": {"emit": emit, "run_id": run_id, "idempotency_key": idempotency_key,
                                   "load_keys": cache(get_effective_keys)}}

    if workflow_type == "daily_pipeline":
        from app.graphs.daily_pipeline import daily_pipeline_graph
        from app.services.search_checkpoint import encode_checkpoint, restore_checkpoint

        profile = _load_profile(user_id)
        override = payload.get("profile_override") or {}
        if override:
            profile = {**profile, **{
                key: override[key] for key in (
                    "target_roles", "preferred_locations", "years_experience",
                    "min_compensation", "search_preferences",
                ) if key in override
            }}
        restored = restore_checkpoint(run, profile)
        if restored:
            action = {
                "draft_search_plan": "planning the search",
                "discover_jobs": "searching for postings",
                "classify_sources": "classifying the collected links",
                "extract_jds": "reading job descriptions",
                "filter_jobs": "verifying remaining postings",
                "analyze_and_draft": "analyzing remaining matches",
                "save_match": "saving a scored posting",
                "publish_results": "publishing matches",
                "send_digest_email": "delivering the digest",
                "complete": "saving results",
            }[restored["resume_step"]]
            emit({"step": "recovery", "status": "thinking", "message": f"Resumed search from saved progress. Now {action}."})

        def checkpoint(step: str, state: dict) -> None:
            deadline = _parse_iso(run.get("deadline_at"))
            if deadline and _now_utc() >= deadline:
                raise RunDeadlineExceededError("Run exceeded execution deadline.")
            snapshot = encode_checkpoint(run, step, state)
            _update_attempt(run, {"result": snapshot, "updated_at": _now_iso()})
            run["result"] = snapshot

        if run.get("lease_owner"):
            config["configurable"]["checkpoint"] = checkpoint
        res = daily_pipeline_graph.invoke(
            {
                "user_profile": profile,
                "channels": payload.get("channels") or ["tavily", "linkedin", "x"],
                "run_id": run_id,
                "idempotency_key": idempotency_key,
                "send_digest": payload.get("send_digest", True),
                **restored,
            },
            config=config,
        )
        jobs_found = len(res.get("analyzed_jobs") or [])
        email_status = res.get("email_status", "unknown")
        result = {"jobs_found": jobs_found, "email_status": email_status,
                  "job_ids": [job["id"] for job in (res.get("analyzed_jobs") or []) if job.get("id")]}
        backlog = res.get("scoring_backlog") or []
        pending = {job["url"]: job["scoring"] for job in backlog}
        if backlog:
            result["scoring_counts"] = {key: list(pending.values()).count(key)
                                         for key in ("failed", "deferred")}
            result["_scoring_checkpoint"] = encode_checkpoint(
                run, "analyze_and_draft", {**res, "user_profile": profile, "jobs_to_analyze": []}
            )["_search_checkpoint"]
        if payload.get("send_digest") is False:
            result["filter_counts"] = res.get("filter_counts") or {}
            result["review_jobs"] = res.get("review_jobs") or []
            if "screened_jobs" in res:
                saved = {job["url"]: job["id"] for job in res.get("analyzed_jobs") or []
                         if job.get("url") and job.get("id")}
                result["screened_jobs"] = [
                    {**posting, "job_id": saved.get(posting["url"]) if posting["verdict"] == "open" else None,
                     **({"scoring": pending[posting["url"]]} if posting["url"] in pending else {})}
                    for posting in res["screened_jobs"]
                ]
        complete_event = {
            "step": "complete",
            "status": "done",
            "jobs_found": jobs_found,
            "email_status": email_status,
            "message": f"Finished! {jobs_found} new job(s) matched (Email: {email_status}).",
        }
        return result, complete_event

    if workflow_type == "manual_job":
        from app.graphs.daily_pipeline import manual_job_graph

        profile = _load_profile(user_id)
        res = manual_job_graph.invoke(
            {
                "user_profile": profile,
                "run_id": run_id,
                "idempotency_key": idempotency_key,
                "manual_application_url": (payload.get("application_url") or "").strip(),
                "manual_jd_url": (payload.get("jd_url") or "").strip(),
                "manual_jd_text": (payload.get("jd_text") or "").strip(),
                "refresh_application_answers": payload.get("refresh_application_answers") is True,
                "extracted_jobs": [],
                "jobs_to_analyze": [],
                "analyzed_jobs": [],
            },
            config=config,
        )
        analyzed = res.get("analyzed_jobs") or []
        saved_job = analyzed[0] if analyzed else None
        if not saved_job:
            raise ValueError("No job was saved. Check the link or paste the full job description.")
        result = {"job_id": saved_job["id"], "job": saved_job}
        complete_event = {
            "step": "complete",
            "status": "done",
            "job_id": saved_job["id"],
            "job": saved_job,
            "message": (
                f"Ready! {saved_job.get('company', 'Company')} — {saved_job.get('title', 'Role')} "
                f"({saved_job.get('match_score', 0)}% match)."
            ),
        }
        return result, complete_event

    if workflow_type == "github_import":
        from app.graphs.github_kb_agent import github_kb_graph
        from app.services.user_keys import get_saved_github_credentials

        saved_user, saved_token = get_saved_github_credentials(user_id)
        username = (payload.get("github_username") or "").strip() or saved_user
        token = saved_token
        repos = payload.get("repos") or []

        res = github_kb_graph.invoke(
            {
                "user_id": user_id,
                "github_username": username,
                "github_token": token,
                "selected_repos": repos,
                "fetched_projects": [],
                "synthesized_items": [],
                "saved_items": [],
            },
            config={"configurable": {"emit": emit, "run_id": run_id}},
        )
        saved_items = res.get("saved_items") or []
        if not saved_items or len(saved_items) != len(repos):
            raise ValueError(f"Imported {len(saved_items)} of {len(repos)} repositories. Review your library before retrying.")
        result = {"saved_items": saved_items}
        complete_event = {
            "step": "complete",
            "status": "done",
            "saved_items": saved_items,
            "message": f"Imported {len(saved_items)} GitHub project(s) into your Knowledge Base!",
        }
        return result, complete_event

    if workflow_type == "tailor_resume":
        from app.graphs.resume_tailor import resume_tailor_graph
        from app.services.rendercv_builder import VALID_THEMES

        raw_theme = payload.get("theme") or "engineeringresumes"
        theme = raw_theme if raw_theme in VALID_THEMES else "engineeringresumes"
        res = resume_tailor_graph.invoke(
            {
                "user_id": user_id,
                "job_match_id": payload["job_match_id"],
                "run_id": run_id,
                "theme": theme,
                "skills_to_add": payload.get("skills_to_add") or [],
                "skills_to_remove": payload.get("skills_to_remove") or [],
                "job_match": {},
                "master_cv": None,
                "base_resume_text": "",
                "kb_projects": [],
                "grounding_context": "",
                "suggestions": [],
                "structured_cv": {},
                "pdf_bytes": None,
                "typst_source": "",
                "grounded_score": "",
                "critique": "",
                "a4_fit": False,
                "page_count": 0,
                "revision_count": 0,
                "saved_resume": {},
            },
            config={"configurable": {"emit": emit, "run_id": run_id}},
        )
        saved_resume = res.get("saved_resume") or {}
        if not saved_resume:
            raise ValueError(
                f"Resume needs revision. {res.get('critique') or 'Review your master resume and selected skills.'}"
            )
        result = {"saved_resume": saved_resume}
        complete_event = {
            "step": "complete",
            "status": "done",
            "message": "Your tailored PDF is saved to this application.",
            "saved_resume": saved_resume,
        }
        return result, complete_event

    raise ValueError(f"Unsupported workflow type: {workflow_type}")


def execute_claimed_run(run: dict[str, Any], worker_id: str) -> None:
    """Run a leased workflow with periodic lease heartbeat, deadline check, and durable persistence."""
    cfg = get_settings()
    run_id = str(run["id"])
    user_id = str(run["user_id"])
    attempts = int(run.get("attempt_count") or 1)
    max_attempts = int(run.get("max_attempts") or 3)
    lease_seconds = int(cfg.WORKER_LEASE_SECONDS)
    heartbeat_interval = max(3, int(cfg.WORKER_HEARTBEAT_SECONDS))

    lost = threading.Event()
    cancel_flag = threading.Event()
    deadline_flag = threading.Event()
    stop_heartbeat = threading.Event()

    def _heartbeat_loop() -> None:
        while not stop_heartbeat.wait(heartbeat_interval):
            lease_ok, cancel_req, deadline_hit = renew_run_lease(run_id, worker_id, lease_seconds)
            if not lease_ok:
                lost.set()
            if cancel_req:
                cancel_flag.set()
            if deadline_hit:
                deadline_flag.set()
            if not lease_ok or cancel_req or deadline_hit:
                break

    hb_thread = threading.Thread(
        target=_heartbeat_loop,
        name=f"run-hb-{run_id[:8]}",
        daemon=True,
    )
    hb_thread.start()

    def emit(event: dict[str, Any]) -> None:
        if lost.is_set():
            raise LeaseLost()
        if cancel_flag.is_set():
            raise RunCancelledError("Run cancelled by user.")
        deadline = _parse_iso(run.get("deadline_at"))
        if deadline_flag.is_set() or (deadline and _now_utc() >= deadline):
            raise RunDeadlineExceededError("Run exceeded execution deadline.")
        step_name = str(event.get("step") or event.get("type") or "progress")
        append_run_event(run_id, user_id, step_name, {**event, "attempt": attempts})

    try:
        if attempts > 1 and not (run.get("result") or {}).get("_search_checkpoint"):
            emit(
                {
                    "step": "retry",
                    "status": "thinking",
                    "message": f"Retrying interrupted run (attempt {attempts}/{max_attempts})...",
                }
            )
        result, complete_event = _run_workflow_dispatch(run, emit)
        if cancel_flag.is_set():
            _mark_run_cancelled(run)
            return
        _mark_run_succeeded(run, result, complete_event)
    except LeaseLost:
        logger.info("Stopped stale worker for run %s", run_id)
    except RunCancelledError:
        _mark_run_cancelled(run)
    except Exception as exc:
        logger.warning("Durable run %s (%s) failed: %s", run_id, run.get("workflow_type"), exc)
        try:
            _mark_run_failed_or_retry(run, exc)
        except RunCancelledError:
            _mark_run_cancelled(run)
        except LeaseLost:
            logger.info("Stopped stale worker for run %s", run_id)
    finally:
        stop_heartbeat.set()
        hb_thread.join(timeout=2.0)


async def subscribe_run_sse(
    run_id: str,
    user_id: str,
    after_id: int = 0,
):
    """Yield bounded, cursor-resumable SSE frames backed by workflow_run_events."""
    cursor = max(0, int(after_id))
    loop = asyncio.get_running_loop()
    wake_event = register_run_waiter(run_id, loop)
    last_ping = time.monotonic()

    try:
        while True:
            wake_event.clear()
            events = await asyncio.to_thread(list_run_events, run_id, user_id, cursor, 50)
            if not events:
                run = await asyncio.to_thread(get_run, run_id, user_id)
                if not run:
                    return
                if run["status"] in _TERMINAL_STATUSES:
                    events = await asyncio.to_thread(list_run_events, run_id, user_id, cursor, 50)
                    if not events:
                        step = {"succeeded": "complete", "failed": "error", "cancelled": "cancelled"}[run["status"]]
                        fallback = {
                            **(run.get("result") or {}), "run_id": run_id, "step": step,
                            "status": "done" if step == "complete" else "error",
                            "attempt": run.get("attempt_count"),
                            "message": run.get("error") or f"Run {run['status']}.",
                        }
                        yield f"data: {json.dumps(fallback)}\n\n"
                        return

            for row in events:
                cursor = int(row["id"])
                payload = {**row["payload"], "run_id": run_id, "event_id": cursor}
                terminal = payload.get("step") in _TERMINAL_EVENT_STEPS
                if terminal:
                    # A resumed run keeps old terminal events, even on earlier pages.
                    if row is not events[-1]:
                        continue
                    run = await asyncio.to_thread(get_run, run_id, user_id)
                    expected = {"complete": "succeeded", "error": "failed", "cancelled": "cancelled"}
                    if not run or run["status"] != expected[payload["step"]]:
                        continue
                    if payload.get("attempt") is not None and payload["attempt"] != run.get("attempt_count"):
                        continue
                    if await asyncio.to_thread(list_run_events, run_id, user_id, cursor, 1):
                        continue
                    payload = {**(run.get("result") or {}), **payload}
                yield f"id: {cursor}\ndata: {json.dumps(payload)}\n\n"
                last_ping = time.monotonic()
                if terminal:
                    return

            if not events:
                now = time.monotonic()
                if now - last_ping >= 12.0:
                    yield ": ping\n\n"
                    last_ping = now

                try:
                    await asyncio.wait_for(wake_event.wait(), timeout=2.0)
                except asyncio.TimeoutError:
                    pass
    except asyncio.CancelledError:
        # Browser disconnect must never terminate or fail the background workflow run.
        raise
    finally:
        unregister_run_waiter(run_id, loop, wake_event)


class DurableWorker:
    """Postgres-leased worker loop runnable embedded inside FastAPI or standalone."""

    def __init__(self, worker_id: str | None = None, max_workers: int | None = None) -> None:
        cfg = get_settings()
        host = socket.gethostname()[:24]
        self.worker_id = worker_id or f"{host}-{os.getpid()}-{uuid.uuid4().hex[:6]}"
        self.max_workers = max(1, int(max_workers or cfg.WORKER_MAX_CONCURRENT_RUNS))
        self.lease_seconds = max(15, int(cfg.WORKER_LEASE_SECONDS))
        self.poll_interval = max(0.2, float(cfg.WORKER_POLL_INTERVAL_SECONDS))
        self._stop_event = threading.Event()
        self._wake_event = threading.Event()
        self._executor = ThreadPoolExecutor(max_workers=self.max_workers, thread_name_prefix="durable-worker")
        self._active: dict[Future, str] = {}
        self._loop_thread: threading.Thread | None = None

    def start(self) -> None:
        if self._loop_thread and self._loop_thread.is_alive():
            return
        self._stop_event.clear()
        self._loop_thread = threading.Thread(
            target=self._run_loop,
            name=f"worker-sup-{self.worker_id[:12]}",
            daemon=True,
        )
        self._loop_thread.start()
        logger.info("DurableWorker %s started (max_workers=%d)", self.worker_id, self.max_workers)

    def wake(self) -> None:
        self._wake_event.set()

    def stop(self, wait_seconds: float = 5.0) -> None:
        self._stop_event.set()
        self._wake_event.set()
        if self._loop_thread and self._loop_thread.is_alive():
            self._loop_thread.join(timeout=wait_seconds)
        self._executor.shutdown(wait=False, cancel_futures=False)
        logger.info("DurableWorker %s stopped", self.worker_id)

    def process_once(self) -> int:
        """Claim and synchronously process up to max_workers queued/expired runs (useful for tests/CLI)."""
        processed = 0
        while processed < self.max_workers:
            run = claim_next_run(self.worker_id, self.lease_seconds)
            if not run:
                break
            execute_claimed_run(run, self.worker_id)
            processed += 1
        return processed

    def _reap_finished(self) -> None:
        done = [fut for fut in self._active if fut.done()]
        for fut in done:
            run_id = self._active.pop(fut)
            try:
                fut.result()
            except Exception as exc:
                logger.error("Worker future uncaught failure for run %s: %s", run_id, exc)

    def _run_loop(self) -> None:
        delay = self.poll_interval
        while not self._stop_event.is_set():
            self._wake_event.clear()
            self._reap_finished()
            try:
                while len(self._active) < self.max_workers and not self._stop_event.is_set():
                    run = claim_next_run(self.worker_id, self.lease_seconds)
                    if not run:
                        break
                    fut = self._executor.submit(execute_claimed_run, run, self.worker_id)
                    self._active[fut] = str(run["id"])
                    fut.add_done_callback(lambda _: self.wake())
            except Exception as exc:
                logger.warning("DurableWorker poll error: %s", exc)

            # Local enqueues wake immediately. Keep cross-process pickup within five seconds by default.
            if self._wake_event.wait(timeout=delay) or self._active:
                delay = self.poll_interval
            else:
                delay = min(max(5.0, self.poll_interval), delay * 2)
