"""Run-local recovery for the job search graph. No provider clients in snapshots."""
import base64
import json
import zlib

from app.services.user_keys import decrypt_secret, encrypt_secret


# Payload allowlists only. Graph topology is defined by explicit edges.
_RESULTS = ("email_status", "analyzed_jobs", "review_jobs", "filter_counts", "screened_jobs", "scoring_backlog")
_SCORING = ("jobs_to_analyze", *_RESULTS)
STEPS = {
    "draft_search_plan": (),
    "discover_jobs": ("search_plan", "search_queries", "social_queries"),
    "classify_sources": ("search_plan", "web_candidates", "social_candidates", "known_urls"),
    "extract_jds": ("search_plan", "search_urls", "reserve_urls", "known_urls", "social_posts"),
    "filter_jobs": ("search_plan", "extracted_jobs", "verified", "reserve_urls", "known_urls"),
    "analyze_and_draft": _SCORING,
    "save_match": ("prepared_match", *_SCORING),
    "publish_results": _RESULTS,
    "send_digest_email": _RESULTS,
    "complete": _RESULTS,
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
    result = {"_search_checkpoint": encrypt_secret(packed)}
    # Publish only safe identifiers before potentially slow or failed email delivery.
    if step in ("send_digest_email", "complete") and state.get("send_digest") is not False:
        jobs = inputs.get("analyzed_jobs", [])
        result.update(job_ids=[job["id"] for job in jobs if job.get("id")],
                      jobs_found=len(jobs), email_status=state.get("email_status") or "pending")
    return result


def restore_checkpoint(run: dict, profile: dict) -> dict:
    token = (run.get("result") or {}).get("_search_checkpoint")
    if not token:
        return {}
    try:
        saved = json.loads(zlib.decompress(base64.b64decode(decrypt_secret(token))))
        step = saved["step"]
        if (saved["version"] != 1 or saved["run"] != str(run["id"])
                or saved["owner"] != str(run["user_id"]) or step not in STEPS):
            raise ValueError
        inputs = saved["inputs"]
        inputs.pop("saved_roles", None)  # pre-redesign snapshots
        profile.update(saved["preferences"])
        return {**inputs, "resume_step": step}
    except (ValueError, KeyError, TypeError, zlib.error) as exc:
        raise ValueError("Could not restore this search safely. Start a new search.") from exc
