"""Cheap, deterministic triage before spending extraction and model calls."""
import re
from urllib.parse import parse_qsl, urlsplit


def posting_key(url: str) -> tuple:
    """Ignore campaign tags but keep job IDs and hash-routed application paths."""
    parts = urlsplit(url)
    params = tuple(sorted(
        (key, value) for key, value in parse_qsl(parts.query, keep_blank_values=True)
        if not key.lower().startswith("utm_") and key.lower() not in {"gh_src", "gclid", "fbclid", "trk"}
    ))
    fragment = "" if parts.fragment in {"apply", "application-form"} else parts.fragment
    return parts.netloc.lower(), parts.path.rstrip("/"), params, fragment


def _terms(text: str) -> set[str]:
    words = re.findall(r"[\w+#]+", text.casefold().replace("machine learning", "ml")
                       .replace("artificial intelligence", "ai").replace("bengaluru", "bangalore"))
    return {"intern" if word == "internship" else word for word in words} - {
        "the", "a", "and", "or", "for", "in", "jobs", "job",
    }


def relevance(item: dict, profile: dict) -> float:
    """Use the best matching target, so multiple roles don't dilute each other."""
    title = _terms(item.get("title") or "")
    snippet = _terms((item.get("content") or "")[:800])
    combined = title | snippet
    roles = [_terms(role) for role in profile.get("target_roles") or []]
    score = max((
        (3 * len(title & role) + len(combined & role)) / len(role)
        for role in roles if role
    ), default=0)
    if any(loc and loc <= combined for loc in map(_terms, profile.get("preferred_locations") or [])):
        score += 0.5
    senior = {"senior", "sr", "staff", "principal", "lead", "director"}
    if (profile.get("years_experience") or 0) <= 1 and title & senior and not any(role & senior for role in roles):
        score -= 3
    return score


def shortlist(buckets: list[list[dict]], profile: dict, limit: int) -> list[str]:
    """Reserve one competitive result per source, then fill by relevance."""
    ranked = []
    for index, bucket in enumerate(buckets):
        for item in bucket:
            ranked.append((relevance(item, profile), index, item["url"]))
    ranked.sort(key=lambda row: row[0], reverse=True)
    selected = []
    seen = set()
    represented = set()
    for diversify in (True, False):
        for score, index, url in ranked:
            if diversify and (index in represented or score < 1):
                continue
            key = posting_key(url)
            if key in seen:
                continue
            seen.add(key)
            represented.add(index)
            selected.append(url)
            if len(selected) == limit:
                return selected
    return selected
