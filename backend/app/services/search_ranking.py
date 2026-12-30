"""Cheap, deterministic triage before spending extraction and model calls."""
import re
from urllib.parse import parse_qsl, urljoin, urlsplit


def posting_key(url: str) -> tuple:
    """Ignore campaign tags but keep job IDs and hash-routed application paths."""
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    path = parts.path.strip("/").split("/")
    if host in {"boards.greenhouse.io", "job-boards.greenhouse.io"} and "jobs" in path and path[-1].isdigit():
        return ("greenhouse", path[-1])
    if host in {"jobs.lever.co", "jobs.ashbyhq.com"} and len(path) >= 2 and re.fullmatch(r"[a-f0-9-]{32,36}", path[1], re.I):
        return (host, path[0], path[1])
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


_COLLECTION = re.compile(
    r"\b(?:\d{1,5}\+?\s+(?:(?:new|open|available|remote|matching|active|engineering|ai|ml)\s+){0,4}"
    r"(?:jobs|openings|vacancies|internships|job results|positions)\b|"
    r"(?:browse|explore|view|find|search)\s+(?:all\s+)?\d+\+?\s+.{0,48}?(?:jobs|internships)\b)", re.I
)


def directory_entries(job: dict, boards: tuple) -> list[dict] | None:
    """None means single page. An empty list means a directory without usable detail links."""
    text = job.get("jd_markdown") or ""
    if "Post URL:" in text:
        return None
    header = (job.get("source_title") or "") + "\n" + text[:600]
    multiple = len(re.findall(r'"@type"\s*:\s*"JobPosting"', text, re.I)) > 1
    entries = {}
    parent = urlsplit(job["url"]).hostname
    for title, target in re.findall(r"\[([^\]\n]{3,140})\]\(([^)\s]+)\)", text[:12000]):
        try:
            url = urljoin(job["url"], target)
            parts = urlsplit(url)
            host = parts.hostname or ""
            if (parts.scheme != "https" or not host or parts.username or parts.port not in (None, 443)
                    or not (host == parent or any(host == d or host.endswith("." + d) for group in boards for d in group))):
                continue
            if not (re.search(r"/(?:jobs?|careers?|positions?|internships?|openings?)/[^/]+", parts.path, re.I)
                    or host in {"jobs.lever.co", "jobs.ashbyhq.com"}):
                continue
            if posting_key(url) != posting_key(job["url"]):
                entries[posting_key(url)] = {"title": title, "url": url}
        except ValueError:
            continue
    if multiple or _COLLECTION.search(header) or (len(entries) >= 3 and not re.search(
            r"responsibilities|qualifications|requirements|about (?:the|this) role", text[:1800], re.I)):
        return list(entries.values())
    return None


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
    if _COLLECTION.search(item.get("title") or ""):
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
