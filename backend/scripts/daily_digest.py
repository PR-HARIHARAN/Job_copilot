"""GitHub Actions entry point. Uses only the runner's Python standard library."""

import argparse
import http.client
import json
import os
import time
from urllib.parse import urlsplit


def request(base, trigger, timeout):
    headers = {"Accept": "application/json"}
    path = base.path.rstrip("/")
    if trigger:
        headers["Authorization"] = "Bearer " + os.environ["CRON_SECRET"]
        path += "/api/cron/daily-digest"
    else:
        path += "/health"

    # Never forward the cron credential through a redirect.
    conn = http.client.HTTPSConnection(base.netloc, timeout=timeout)
    try:
        conn.request("POST" if trigger else "GET", path, headers=headers)
        response = conn.getresponse()
        if response.status >= 300:
            return response.status, {}
        try:
            body = json.loads(response.read())
        except (ValueError, UnicodeError):
            # Render can serve an HTML loading screen during startup.
            body = {}
        return response.status, body if isinstance(body, dict) else {}
    finally:
        conn.close()


def run(stage):
    base = urlsplit(os.getenv("BACKEND_URL", "").strip())
    if base.scheme != "https" or not base.hostname or base.username or base.query or base.fragment:
        raise SystemExit("Set BACKEND_URL to the HTTPS backend base URL.")
    trigger = stage == "trigger"
    if trigger and not os.getenv("CRON_SECRET"):
        raise SystemExit("CRON_SECRET is missing.")

    # Retries reuse the backend's per-user cron:<UTC day> idempotency key.
    start = time.monotonic()
    deadline = start + 600
    attempt = 0
    while (remaining := deadline - time.monotonic()) > 0:
        attempt += 1
        print(f"{stage} attempt {attempt} at +{int(time.monotonic() - start)}s")
        try:
            status, body = request(base, trigger, min(remaining, 180 if trigger else 60))
        except (OSError, http.client.HTTPException) as exc:
            reason = type(exc).__name__
        else:
            if status == 200 and not trigger and body.get("status") == "ok":
                print("Backend ready.")
                return
            if status == 202 and trigger and body.get("status") == "accepted":
                queued, reused, errors = (body.get(k) for k in ("queued", "already_queued", "errors"))
                if type(queued) is int and type(reused) is int and isinstance(errors, list):
                    # The response also includes user IDs and raw errors. Log only counts.
                    print(f"Queued {queued}, reused {reused}, failed {len(errors)}.")
                    if not errors:
                        return
            if 300 <= status < 500 and status not in (408, 429):
                raise SystemExit(f"{stage} returned HTTP {status}. Check the URL and credentials.")
            reason = f"HTTP {status}, {stage} not confirmed"

        delay = min(10 * attempt, 30)
        print(reason)
        if (trigger and attempt >= 3) or time.monotonic() + delay >= deadline:
            break
        print(f"Retrying in {delay}s.")
        time.sleep(delay)
    raise SystemExit(f"{stage} failed after {attempt} attempts. Check Render events and logs.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=["health", "trigger"])
    run(parser.parse_args().stage)
