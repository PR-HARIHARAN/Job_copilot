import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from app.db import get_supabase
from app.services.object_storage import delete_resume_objects, list_user_resume_objects
from app.services.user_keys import get_effective_keys
from app.services.vector_store import delete_kb_vectors, is_vector_configured, list_kb_vectors

logger = logging.getLogger(__name__)


def reconcile_user_orphans(
    user_id: str,
    max_items: int = 100,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Sweep orphaned resume Storage objects and stale Upstash vectors for one user (bounded)."""
    budget = max(1, min(int(max_items), 500))
    supabase = get_supabase()

    # 1) Reconcile Storage objects not referenced by any resumes row
    resume_rows = (
        supabase.table("resumes")
        .select("pdf_storage_path, tex_storage_path")
        .eq("user_id", user_id)
        .limit(500)
        .execute()
        .data
        or []
    )
    referenced: set[str] = set()
    for row in resume_rows:
        for col in ("pdf_storage_path", "tex_storage_path"):
            val = (row.get(col) or "").strip()
            if val:
                referenced.add(val)

    stored_paths = list_user_resume_objects(user_id, limit=budget)
    orphaned_storage = [p for p in stored_paths if p not in referenced][:budget]

    storage_deleted = 0
    if orphaned_storage and not dry_run:
        delete_resume_objects(user_id, orphaned_storage)
        storage_deleted = len(orphaned_storage)

    # 2) Reconcile stale/malformed Upstash KB vectors (missing title & content)
    stale_vector_ids: list[str] = []
    vectors_deleted = 0
    keys = get_effective_keys(user_id)
    if is_vector_configured(keys.upstash_vector_rest_url, keys.upstash_vector_rest_token):
        try:
            vectors = list_kb_vectors(
                keys.upstash_vector_rest_url,
                keys.upstash_vector_rest_token,
                user_id,
                limit=budget,
            )
            for item in vectors:
                title = (item.get("title") or "").strip()
                content = (item.get("content") or "").strip()
                if not title and not content:
                    stale_vector_ids.append(str(item["id"]))
                if len(stale_vector_ids) >= budget:
                    break

            if stale_vector_ids and not dry_run:
                delete_kb_vectors(
                    keys.upstash_vector_rest_url,
                    keys.upstash_vector_rest_token,
                    user_id,
                    stale_vector_ids,
                )
                vectors_deleted = len(stale_vector_ids)
        except Exception as exc:
            logger.warning("Vector orphan reconciliation skipped for user %s: %s", user_id, exc)

    # 3) Prune terminal workflow runs older than 30 days
    pruned_runs = 0
    cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    if not dry_run:
        try:
            old_runs = (
                supabase.table("workflow_runs")
                .select("id")
                .eq("user_id", user_id)
                .in_("status", ["succeeded", "failed", "cancelled"])
                .lt("finished_at", cutoff)
                .limit(budget)
                .execute()
                .data
                or []
            )
            if old_runs:
                old_ids = [r["id"] for r in old_runs]
                supabase.table("workflow_runs").delete().eq("user_id", user_id).in_("id", old_ids).execute()
                pruned_runs = len(old_ids)
        except Exception as exc:
            logger.debug("Old workflow run cleanup skipped for %s: %s", user_id, exc)

    return {
        "user_id": user_id,
        "dry_run": dry_run,
        "orphaned_storage_found": len(orphaned_storage),
        "storage_deleted": storage_deleted,
        "stale_vectors_found": len(stale_vector_ids),
        "vectors_deleted": vectors_deleted,
        "pruned_runs": pruned_runs,
    }


def reconcile_orphans_batch(
    max_users: int = 20,
    max_items_per_user: int = 100,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Bounded maintenance sweep across onboarded users with per-user error isolation."""
    supabase = get_supabase()
    profiles = (
        supabase.table("user_profiles")
        .select("user_id")
        .limit(max(1, min(int(max_users), 100)))
        .execute()
        .data
        or []
    )

    total_storage_deleted = 0
    total_vectors_deleted = 0
    total_runs_pruned = 0
    errors: list[dict[str, str]] = []
    results: list[dict[str, Any]] = []

    for prof in profiles:
        uid = str(prof["user_id"])
        try:
            res = reconcile_user_orphans(uid, max_items=max_items_per_user, dry_run=dry_run)
            results.append(res)
            total_storage_deleted += res["storage_deleted"]
            total_vectors_deleted += res["vectors_deleted"]
            total_runs_pruned += res["pruned_runs"]
        except Exception as exc:
            logger.warning("Reconciliation failed for user %s: %s", uid, exc)
            errors.append({"user_id": uid, "error": str(exc)[:200]})

    return {
        "dry_run": dry_run,
        "users_checked": len(profiles),
        "storage_deleted": total_storage_deleted,
        "vectors_deleted": total_vectors_deleted,
        "pruned_runs": total_runs_pruned,
        "errors": errors,
        "details": results,
    }
