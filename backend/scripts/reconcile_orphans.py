"""Bounded maintenance job to reconcile orphaned resume Storage objects and stale Upstash vectors.

Usage:
    cd backend
    uv run python scripts/reconcile_orphans.py --dry-run
    uv run python scripts/reconcile_orphans.py --max-users 20 --max-items 100
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.maintenance import reconcile_orphans_batch


def main() -> int:
    parser = argparse.ArgumentParser(description="Reconcile orphaned Storage objects and stale vectors.")
    parser.add_argument("--dry-run", action="store_true", help="Report orphans without deleting.")
    parser.add_argument("--max-users", type=int, default=20, help="Maximum users per batch.")
    parser.add_argument("--max-items", type=int, default=100, help="Maximum items per user.")
    args = parser.parse_args()

    summary = reconcile_orphans_batch(
        max_users=args.max_users,
        max_items_per_user=args.max_items,
        dry_run=args.dry_run,
    )
    print(json.dumps(summary, indent=2))
    return 0 if not summary.get("errors") else 1


if __name__ == "__main__":
    raise SystemExit(main())
