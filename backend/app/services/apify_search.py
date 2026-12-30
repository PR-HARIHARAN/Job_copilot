import re
from langchain_apify import ApifyWrapper
from langchain_core.documents import Document
from app.config import get_settings

URL_REGEX = re.compile(r"https?://[^\s\)\]>\"']+")
IGNORED_DOMAINS = (
    "linkedin.com/posts/",
    "linkedin.com/feed/",
    "linkedin.com/in/",
    "linkedin.com/company/",
    "licdn.com",
    "x.com/",
    "twitter.com/",
    "t.co/",
    "youtu.be",
    "youtube.com",
    "instagram.com",
)


def extract_apply_urls(text: str) -> list[str]:
    """Extract candidate application portal URLs from post text or comments."""
    urls: list[str] = []
    seen: set[str] = set()
    for match in URL_REGEX.findall(text or ""):
        clean = match.rstrip(".,;:!?")
        lower = clean.lower()
        if any(bad in lower for bad in IGNORED_DOMAINS):
            continue
        if clean not in seen:
            seen.add(clean)
            urls.append(clean)
    return urls


def social_openings(post: dict) -> list[dict]:
    """Bind only explicit, local application links. Never infer order from metadata."""
    text = re.split(r"(?m)^(?:Links:|Comments:)", post["text"])[0].strip()
    body = re.split(r"(?m)^Post URL:[^\n]*\n", text, maxsplit=1)[-1].strip()
    source = post["post_url"]
    fallback = [{**post, "text": text, "apply_urls": []}]
    links = extract_apply_urls(body)
    if not links:
        return fallback
    # A role and its Apply line must be in the same paragraph.
    openings = []
    for block in re.split(r"\n\s*\n", body):
        urls = extract_apply_urls(block)
        if not urls:
            continue
        if len(urls) != 1 or not re.search(
            r"(?i)\b(?:apply(?:\s+(?:here|now|at|link))?|application(?: link)?)\s*[:\-]?\s*"
            + re.escape(urls[0]), block
        ):
            return fallback
        if len(block.split(urls[0])[0].split()) < 4 or block.count(urls[0]) != 1:
            return fallback
        openings.append({**post, "text": f"Post URL: {source}\n\n{block.strip()}",
                         "apply_urls": urls})
    return openings if len(openings) == len(links) else fallback


def source_only(job: dict) -> bool:
    """Recheck saved social records too, including pre-split imports."""
    text = (job.get("jd_markdown") or "").split("--- SOCIAL POST ---")[-1].strip()
    url = job.get("url") or ""
    if not re.search(r"(?m)^Post URL:", text):
        return bool(job.get("discovery_source_url"))
    parts = social_openings({"post_url": job.get("discovery_source_url") or "", "text": text})
    if len(parts) != 1 or parts[0]["apply_urls"] != [url]:
        return True
    employer = (job.get("company") or "").strip().casefold()
    body = parts[0]["text"].partition("\n\n")[2].split(url)[0].casefold()
    if not employer or not re.search(r"(?<!\w)" + re.escape(employer) + r"(?!\w)", body):
        return True
    # A fetched page that doesn't corroborate the employer may be a stale redirect.
    page, marker, _ = job["jd_markdown"].partition("--- SOCIAL POST ---")
    return bool(marker and employer not in page.casefold())


def _get_apify_wrapper(token: str) -> ApifyWrapper | None:
    clean = (token or "").strip()
    if not clean:
        return None
    return ApifyWrapper(apify_token=clean)


SPAM_TAGS = ("#jobalert", "#jobsearch", "#freshersjobs")


def _is_aggregator_spam(text: str) -> bool:
    lower = (text or "").lower()
    # A single hiring hashtag is common on legitimate recruiter posts.
    return "telegram.me" in lower or "t.me/" in lower or sum(m in lower for m in SPAM_TAGS) >= 2


def search_linkedin_posts(
    queries: list[str],
    max_posts: int = 5,
    api_token: str | None = None,
) -> list[dict]:
    """Run cookie-less harvestapi/linkedin-post-search via langchain-apify ApifyWrapper (low-credit)."""
    settings = get_settings()
    apify = _get_apify_wrapper((api_token or "").strip())
    if not apify or not queries:
        return []

    clean_queries = [
        " ".join(w.strip(".,;:!?'\"") for w in q.split() if w.strip(".,;:!?'\""))
        for q in queries[:2]
    ]
    clean_queries = [q for q in clean_queries if q]
    if not clean_queries:
        return []

    run_input = {
        "searchQueries": clean_queries,
        "postedLimit": "month",
        "sortBy": "date",
        "maxPosts": max_posts,
        "maxComments": 3,
        "scrapeReactions": False,
        "postNestedReactions": False,
        "scrapeComments": True,
        "postNestedComments": True,
    }

    def _map_linkedin_item(item: dict) -> Document:
        # Skip standalone comment items; nested comments are attached to posts
        if item.get("type") == "comment":
            return Document(page_content="", metadata={"has_text": False})

        post_text = item.get("content") or item.get("text") or ""
        post_url = item.get("linkedinUrl") or item.get("url") or item.get("shareLinkedinUrl") or ""
        author = item.get("author") or {}
        author_name = author.get("name") or item.get("authorName") or "LinkedIn Author"
        author_headline = author.get("info") or author.get("headline") or ""

        # Extract any links embedded in contentAttributes (e.g. lnkd.in or external URLs)
        attr_links: list[str] = []
        for attr in item.get("contentAttributes") or []:
            if isinstance(attr, dict):
                for k in ("textLink", "hyperlink", "url"):
                    val = attr.get(k)
                    if val and str(val).startswith("http"):
                        attr_links.append(str(val))

        comments = item.get("comments") or []
        comment_texts = []
        for c in comments[:8]:
            if isinstance(c, dict):
                ct = c.get("text") or c.get("content") or c.get("commentary") or ""
                if ct:
                    comment_texts.append(ct)
            elif isinstance(c, str):
                comment_texts.append(c)

        combined_text = (
            f"Source: LinkedIn Post by {author_name} ({author_headline})\n"
            f"Post URL: {post_url}\n\n"
            f"{post_text}\n\n"
            + ("Links: " + " ".join(attr_links) + "\n\n" if attr_links else "")
            + ("Comments:\n" + "\n".join(comment_texts) if comment_texts else "")
        ).strip()

        return Document(
            page_content=combined_text[:10000],
            metadata={"source": "linkedin_post", "post_url": post_url, "has_text": bool(post_text.strip())},
        )

    results: list[dict] = []
    try:
        loader = apify.call_actor(
            actor_id=settings.APIFY_LINKEDIN_ACTOR,
            run_input=run_input,
            timeout_secs=45,
            dataset_mapping_function=_map_linkedin_item,
        )
        for doc in loader.load():
            post_url = doc.metadata.get("post_url", "")
            if not post_url or not doc.metadata.get("has_text") or _is_aggregator_spam(doc.page_content):
                continue
            results.append(
                {
                    "source": "linkedin_post",
                    "post_url": post_url,
                    "apply_urls": extract_apply_urls(doc.page_content),
                    "text": doc.page_content,
                }
            )
    except Exception as exc:
        if not results:
            raise RuntimeError("LinkedIn search failed") from exc

    return results


def search_x_posts(
    queries: list[str],
    max_items: int = 5,
    api_token: str | None = None,
) -> list[dict]:
    """Run low-cost cookie-less Apify X.com search actor via langchain-apify ApifyWrapper."""
    settings = get_settings()
    apify = _get_apify_wrapper((api_token or "").strip())
    if not apify or not queries:
        return []

    run_input = {
        "searchTerms": queries[:2],
        "searchQueries": queries[:2],
        "maxItems": max_items,
        "maxTweets": max_items,
        "queryType": "Latest",
        "lang": "en",
    }

    def _map_x_item(item: dict) -> Document:
        tweet_text = item.get("text") or item.get("fullText") or ""
        tweet_url = item.get("url") or item.get("twitterUrl") or ""
        author = item.get("author") or {}
        handle = author.get("userName") or author.get("username") or "user"

        expanded_urls: list[str] = []
        for u in (item.get("entities") or {}).get("urls") or []:
            if isinstance(u, dict) and u.get("expanded_url"):
                expanded_urls.append(u["expanded_url"])

        combined_text = (
            f"Source: X.com Post by @{handle}\n"
            f"Post URL: {tweet_url}\n\n"
            f"{tweet_text}\n"
            + ("\nLinks: " + " ".join(expanded_urls) if expanded_urls else "")
        ).strip()

        return Document(
            page_content=combined_text[:8000],
            metadata={"source": "x_post", "post_url": tweet_url, "has_text": bool(tweet_text.strip())},
        )

    results: list[dict] = []
    try:
        loader = apify.call_actor(
            actor_id=settings.APIFY_X_ACTOR,
            run_input=run_input,
            timeout_secs=45,
            dataset_mapping_function=_map_x_item,
        )
        for doc in loader.load():
            tweet_url = doc.metadata.get("post_url", "")
            if not tweet_url or not doc.metadata.get("has_text") or _is_aggregator_spam(doc.page_content):
                continue
            results.append(
                {
                    "source": "x_post",
                    "post_url": tweet_url,
                    "apply_urls": extract_apply_urls(doc.page_content),
                    "text": doc.page_content,
                }
            )
    except Exception as exc:
        if not results:
            raise RuntimeError("X search failed") from exc

    return results
