"""Run-local recovery for the linear job search graph. No provider clients in snapshots."""
import base64
import json
import zlib

from app.services.user_keys import decrypt_secret, encrypt_secret


# Only the next node's inputs survive. Drop raw postings once the digest is ready.
STEPS = {
    "draft_search_plan": (),
    "discover_jobs": ("search_plan", "search_queries", "social_queries"),
    "extract_jds": ("search_plan", "search_urls", "reserve_urls", "known_urls", "social_posts", "saved_roles"),
    "filter_jobs": ("search_plan", "extracted_jobs", "saved_roles", "verified", "reserve_urls", "known_urls"),
    "analyze_and_draft": ("jobs_to_analyze", "saved_roles", "analyzed_jobs", "review_jobs", "filter_counts", "screened_jobs", "scoring_backlog"),
    "send_digest_email": ("analyzed_jobs", "review_jobs", "filter_counts", "screened_jobs", "scoring_backlog"),
    "complete": ("analyzed_jobs", "email_status", "review_jobs", "filter_counts", "screened_jobs", "scoring_backlog"),
}
DIGEST_FIELDS = (
    "id", "url", "company", "title", "match_score", "location", "compensation",
    "posting_year", "why_match", "summary", "missing_keywords",
)


def encode_checkpoint(run: dict, step: str, state: dict) -> dict:
    inputs = {name: state[name] for name in STEPS[step] if name in state}
    if "analyzed_jobs" in inputs:
        inputs["analyzed_jobs"] = [
            {key: job[key] for key in DIGEST_FIELDS if key in job}
            for job in inputs["analyzed_jobs"]
        ]
    profile = state["user_profile"]
    snapshot = {
        "version": 1, "run": str(run["id"]), "owner": str(run["user_id"]),
        "step": step, "inputs": inputs,
        "preferences": {k: profile.get(k) for k in ("target_roles", "preferred_locations", "years_experience")},
    }
    raw = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).encode()
    packed = base64.b64encode(zlib.compress(raw, level=1)).decode()
    return {"_search_checkpoint": encrypt_secret(packed)}


def restore_checkpoint(run: dict, profile: dict) -> dict:
    token = (run.get("result") or {}).get("_search_checkpoint")
    if not token:
        return {}
    try:
        saved = json.loads(zlib.decompress(base64.b64decode(decrypt_secret(token))))
        step = saved["step"]
        if (saved["version"] != 1 or saved["run"] != str(run["id"])
                or saved["owner"] != str(run["user_id"]) or step not in STEPS or step == "draft_search_plan"):
            raise ValueError
        inputs = saved["inputs"]
        if "saved_roles" in inputs:
            inputs["saved_roles"] = [tuple(pair) for pair in inputs["saved_roles"]]
        profile.update(saved["preferences"])
        return {**inputs, "resume_step": step}
    except (ValueError, KeyError, TypeError, zlib.error) as exc:
        raise ValueError("Could not restore this search safely. Start a new search.") from exc
