import pytest

from app.services.apify_search import social_openings, source_only


@pytest.mark.parametrize("reverse", [True, False])
def test_social_application_belongs_to_role(reverse):
    source = "https://www.linkedin.com/posts/example"
    roles = ["Testsigma graduate trainee engineer Apply: https://lnkd.in/test",
             "Karya research engineering intern Apply: https://lnkd.in/karya"]
    text = f"Post URL: {source}\n\n" + "\n\n".join(roles[:: -1 if reverse else 1])
    text += "\nComments:\nApply: https://example.com/other"
    parts = social_openings({"post_url": source, "text": text})
    assert len(parts) == 2
    part = next(p for p in parts if "Karya" in p["text"])
    assert part["apply_urls"] == ["https://lnkd.in/karya"]
    job = dict(company="Karya", discovery_source_url=source, url=part["apply_urls"][0])
    assert not source_only(dict(job, jd_markdown=part["text"]))
    assert source_only(dict(job, jd_markdown=text, url="https://lnkd.in/test"))
    assert source_only(dict(job, jd_markdown=part["text"], company="Testsigma"))


def test_ambiguous_social_links_are_source_only():
    for text in ["Apply: https://example.org/a https://example.org/b", "Message us\nComments:\nhttps://example.org/c"]:
        assert social_openings({"post_url": "https://x.com/example", "text": text})[0]["apply_urls"] == []


def test_parallel_digest_senders_are_isolated(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from types import SimpleNamespace

    import httpx
    from app.services import emailer

    barrier = Barrier(2)
    requests = {}

    def send_request(url, *, headers, json, timeout):
        barrier.wait(timeout=5)
        requests[json["from"]] = (headers.copy(), json["to"])
        return httpx.Response(200, request=httpx.Request("POST", url))

    monkeypatch.setattr(emailer.httpx, "post", send_request)

    def deliver(name):
        keys = SimpleNamespace(email_provider="resend", resend_api_key=f"fake-{name}", from_email=name)
        return emailer.send_daily_digest_email(
            f"{name}@example.org", [{"company": "Example"}], "https://example.org",
            keys, idempotency_key=name,
        )

    names = ["alice", "ben"]
    with ThreadPoolExecutor(2) as pool:
        assert list(pool.map(deliver, names)) == ["sent_resend", "sent_resend"]
    for name in names:
        assert requests[name] == ({"Authorization": f"Bearer fake-{name}",
                                   "Idempotency-Key": name}, [f"{name}@example.org"])


def test_graph_separates_employers_before_screening(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import MagicMock

    from app.graphs import daily_pipeline as pipeline

    source = "https://linkedin.com/posts/roundup"
    text = (f"Post URL: {source}\n\nTestsigma graduate trainee engineer Apply: https://lnkd.in/test"
            "\n\nKarya research engineering intern Apply: https://lnkd.in/karya")
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.execute.return_value.data = []
    monkeypatch.setattr(pipeline, "get_supabase", lambda: db)
    monkeypatch.setattr(pipeline, "_run_keys", lambda *_: SimpleNamespace(apify_api_token="test", tavily_api_key=""))
    monkeypatch.setattr(pipeline, "search_linkedin_posts", lambda *_a, **_k: [
        {"post_url": source, "text": text, "apply_urls": ["https://lnkd.in/test", "https://lnkd.in/karya"]}
    ])
    state = {"user_profile": {"user_id": "test"}, "channels": ["linkedin"], "social_queries": ["intern"]}
    state.update(pipeline.discover_sources(state, {}))
    state.update(pipeline.classify_sources(state, {}))
    jobs = pipeline.extract_jds(state, {})["extracted_jobs"]
    assert len(jobs) == 2
    karya = next(job for job in jobs if "Karya" in job["jd_markdown"])
    assert "Testsigma" not in karya["jd_markdown"]
    assert karya["url"] == "https://lnkd.in/karya"
    assert karya["discovery_source_url"] == source
    assert not source_only(dict(karya, company="Karya"))
    assert source_only(dict(karya, company="Karya",
                            jd_markdown="Testsigma jobs --- SOCIAL POST ---" + karya["jd_markdown"]))
