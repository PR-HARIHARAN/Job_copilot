"""One-time migration script to encrypt legacy plaintext user_profiles.github_token rows.

Run BEFORE executing the DROP COLUMN statement in supabase/migration_v7_security_hardening.sql
(or before running the DROP COLUMN portion if any users still have legacy plaintext tokens).

Usage:
    cd backend
    uv run python scripts/migrate_github_tokens.py
"""

from __future__ import annotations

import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.db import get_supabase
from app.services.user_keys import save_saved_github_credentials

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("migrate_github_tokens")


def migrate_legacy_github_tokens() -> dict[str, int]:
    """Read plaintext user_profiles.github_token rows, encrypt into user_api_keys, and clear plaintext."""
    supabase = get_supabase()
    try:
        resp = (
            supabase.table("user_profiles")
            .select("user_id, github_username, github_token")
            .neq("github_token", "")
            .execute()
        )
    except Exception as exc:
        logger.info("No legacy github_token column or rows to migrate: %s", exc)
        return {"migrated": 0, "skipped": 0}

    rows = resp.data or []
    migrated = 0
    skipped = 0
    for row in rows:
        user_id = str(row.get("user_id") or "").strip()
        token = str(row.get("github_token") or "").strip()
        username = str(row.get("github_username") or "").strip()
        if not user_id or not token:
            skipped += 1
            continue
        save_saved_github_credentials(user_id, username, token)
        supabase.table("user_profiles").update({"github_token": ""}).eq("user_id", user_id).execute()
        migrated += 1

    logger.info("GitHub token migration complete: migrated=%d skipped=%d", migrated, skipped)
    return {"migrated": migrated, "skipped": skipped}


if __name__ == "__main__":
    migrate_legacy_github_tokens()
