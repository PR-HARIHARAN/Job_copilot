"""Ordered migration manifest validator and optional staging Postgres replay verifier.

Usage:
    cd backend
    uv run python scripts/verify_migrations.py
    DATABASE_URL=postgresql://... uv run python scripts/verify_migrations.py --apply
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
SUPABASE_DIR = ROOT / "supabase"
MANIFEST_PATH = SUPABASE_DIR / "migrations" / "manifest.json"

REQUIRED_TABLES = [
    "user_profiles",
    "knowledge_base_items",
    "job_matches",
    "application_answers",
    "chat_messages",
    "digest_logs",
    "resumes",
    "user_api_keys",
    "github_oauth_states",
    "workflow_runs",
    "workflow_run_events",
    "schema_migrations",
    "application_packets",
    "application_events",
]


def load_ordered_migrations() -> list[dict]:
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    entries = manifest.get("migrations") or []
    ordered: list[dict] = []
    seen_versions: set[str] = set()
    for entry in entries:
        ver = str(entry["version"])
        if ver in seen_versions:
            raise ValueError(f"Duplicate migration version in manifest: {ver}")
        seen_versions.add(ver)
        sql_path = SUPABASE_DIR / entry["file"]
        if not sql_path.exists():
            raise FileNotFoundError(f"Missing migration file: {sql_path}")
        sql_text = sql_path.read_text(encoding="utf-8")
        digest = hashlib.sha256(sql_text.encode("utf-8")).hexdigest()
        ordered.append({**entry, "path": str(sql_path), "checksum": digest, "sql": sql_text})
    return ordered


def replay_against_postgres(dsn: str, ordered: list[dict], apply_changes: bool) -> None:
    try:
        import psycopg  # type: ignore
    except ImportError as exc:
        raise RuntimeError("Install psycopg[binary] to replay migrations directly against DATABASE_URL.") from exc

    with psycopg.connect(dsn) as conn:
        with conn.cursor() as cur:
            if apply_changes:
                for item in ordered:
                    cur.execute(item["sql"])
                    cur.execute(
                        """
                        insert into public.schema_migrations (version, filename, checksum)
                        values (%s, %s, %s)
                        on conflict (version) do update set checksum = excluded.checksum
                        """,
                        (item["version"], item["file"], item["checksum"]),
                    )
                conn.commit()

            cur.execute(
                """
                select table_name
                from information_schema.tables
                where table_schema = 'public'
                """
            )
            present = {row[0] for row in cur.fetchall()}
            missing = [t for t in REQUIRED_TABLES if t not in present]
            if missing:
                raise RuntimeError(f"Schema drift detected; missing tables: {missing}")

            cur.execute("select version, filename from public.schema_migrations order by version asc")
            applied = cur.fetchall()
            print(f"Verified {len(REQUIRED_TABLES)} tables; schema_migrations rows: {len(applied)}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify ordered Supabase SQL migrations.")
    parser.add_argument("--apply", action="store_true", help="Replay migrations onto DATABASE_URL.")
    args = parser.parse_args()

    ordered = load_ordered_migrations()
    print(f"Manifest OK: {len(ordered)} ordered migrations verified.")
    for m in ordered:
        print(f"  {m['version']} -> {m['file']} (sha256:{m['checksum'][:12]})")

    dsn = os.getenv("DATABASE_URL", "").strip()
    if dsn:
        replay_against_postgres(dsn, ordered, apply_changes=args.apply)
    elif args.apply:
        print("DATABASE_URL is not set; skipping Postgres replay.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
