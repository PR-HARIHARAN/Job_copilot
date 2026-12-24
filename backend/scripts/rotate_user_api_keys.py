"""Verify or re-encrypt stored credentials from a trusted backend environment."""

import argparse
import logging
import sys
from pathlib import Path

from cryptography.fernet import InvalidToken, MultiFernet

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import get_settings
from app.db import get_supabase
from app.services.user_keys import VALID_KEY_FIELDS, _fernet_from_secret

COLUMNS = tuple(f"{field}_enc" for field in VALID_KEY_FIELDS) + ("github_token_enc",)
PAGE_SIZE = 100


def rotation_values(row, primary, rotation):
    changes = {}
    unreadable = 0
    for column in COLUMNS:
        ciphertext = row.get(column)
        if not ciphertext:
            continue
        encoded = ciphertext.encode("utf-8")
        try:
            primary.decrypt(encoded)
        except InvalidToken:
            try:
                changes[column] = rotation.rotate(encoded).decode("utf-8")
            except InvalidToken:
                unreadable += 1
    return changes, unreadable


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="Write verified replacements. Default is read-only.")
    parser.add_argument("--legacy-service-role", action="store_true", help="Try the historical local encryption fallback for existing ciphertext.")
    args = parser.parse_args()
    logging.disable(logging.CRITICAL)
    settings = get_settings()
    current = settings.API_KEY_ENCRYPTION_SECRET.strip()
    service_secret = settings.SUPABASE_SERVICE_ROLE_KEY.strip()
    if len(current) < 16 or current == service_secret:
        print("A dedicated backend encryption secret is required.")
        return 1
    primary = _fernet_from_secret(current)
    candidates = [settings.API_KEY_ENCRYPTION_PREVIOUS_SECRET.strip()]
    if args.legacy_service_role:
        candidates.append(service_secret)
    rotation = MultiFernet([primary, *[
        _fernet_from_secret(secret) for secret in dict.fromkeys(candidates) if secret and secret != current
    ]])
    table = get_supabase().table("user_api_keys")
    pending = []
    unreadable = populated = offset = 0
    while True:
        rows = (table.select(",".join(("user_id", *COLUMNS))).order("user_id")
                .range(offset, offset + PAGE_SIZE - 1).execute().data or [])
        for row in rows:
            populated += sum(bool(row.get(column)) for column in COLUMNS)
            changes, failures = rotation_values(row, primary, rotation)
            unreadable += failures
            if changes:
                pending.append((row, changes))
        if len(rows) < PAGE_SIZE:
            break
        offset += PAGE_SIZE

    print(f"Populated: {populated}. Need rotation: {sum(len(changes) for _, changes in pending)}. Unreadable: {unreadable}.")
    if unreadable or not args.apply:
        return 1 if unreadable else 0
    for row, changes in pending:
        update = table.update(changes).eq("user_id", row["user_id"])
        for column in changes:
            update = update.eq(column, row[column])
        if not update.execute().data:
            print("A credential changed during rotation. Verify again before retrying.")
            return 1
    print("Rotation completed. Run the read-only check again to confirm.")
    return 0


if __name__ == "__main__":
    try:
        status = main()
    except Exception as exc:
        print(f"Credential rotation stopped ({type(exc).__name__}).")
        status = 1
    raise SystemExit(status)
