from types import SimpleNamespace
from unittest.mock import patch

import pytest

from app.graphs import daily_pipeline as pipeline
from app.services import run_manager
from app.services.apify_search import extract_apply_urls
from app.services.search_ranking import posting_key, shortlist

PROFILE = {"user_id": "owner", "target_roles": ["AI Engineer Intern"],
           "preferred_locations": ["Bangalore"], "years_experience": 0}
KEYS = SimpleNamespace(groq_api_key="test", tavily_api_key="test", apify_api_token="",
                       voyage_api_key="", groq_model="test")
URL = "https://example.org/jobs/1"


def test_rank_before_extraction_and_retain_source_diversity():
    weak = [{"url": f"https://example.org/jobs/{n}", "title": "Senior Sales Director"} for n in range(10, 20)]
    good = {"url": URL, "title": "Artificial Intelligence Engineer Internship in Bengaluru"}
    other = {"url": URL + "?id=2", "title": "AI Engineer"}
    assert shortlist([weak + [good, dict(good, url=URL + "?utm_source=x")], [other]], PROFILE, 2) == [
        URL, other["url"],
    ]
    assert posting_key(URL + "?id=2") != posting_key(URL + "?id=3")
    assert posting_key(URL + "#/jobs/2") != posting_key(URL + "#/jobs/3")


def test_linkedin_uses_apply_link_and_ignores_own_post():
    assert extract_apply_urls(f"Post URL: https://www.linkedin.com/posts/post123\nApply: {URL}") == [URL]


def test_deadline_after_intro_is_visible():
    text = ("description " * 400) + "\nApplications closed yesterday.\n" + ("footer " * 500)
    excerpt = pipeline._posting_excerpt(text, 3500)
    assert len(excerpt) <= 3500
    assert "closed yesterday" in excerpt


@pytest.mark.parametrize("separator", [" ", "\n", "\n\n"])
def test_application_link_survives_long_requirements_section(separator):
    url = "https://jobs.example.org/roles/123?source=board&ref=intern"
    text = ("AI internship " * 300 + "\nQualifications for this role " * 150
            + "\nApply now" + separator + url + "\n" + "Footer " * 800)
    excerpt = pipeline._posting_excerpt(text, 3500)
    assert len(excerpt) <= 3500
    assert "Apply now" in excerpt
    assert url in excerpt


def test_application_url_crossing_excerpt_boundary_stays_intact():
    url = "https://jobs.example.org/apply/456"
    link = f"[Apply now]({url})"
    text = "X" * 2585 + "\n" + link + "\n" + "Footer " * 600
    excerpt = pipeline._posting_excerpt(text, 3500)
    assert len(excerpt) <= 3500
    assert link in excerpt and excerpt.count(url) == 1


def decision(**overrides):
    fields = dict(company_name="Example", role_title="AI Intern", location="Bangalore",
                  posting_year="Not listed", priority_rank=9, verdict="open", reason="Relevant")
    return pipeline.JobFilterResult(**{**fields, **overrides})


class Limited(Exception):
    status_code = 429
    response = SimpleNamespace(headers={"retry-after": "6.2"})


@pytest.mark.parametrize("stage", ["filter", "analyze"])
def test_provider_waits_then_switches_models_without_leaking_response(stage):
    events = []
    timer = pipeline.NodeTimer("daily_pipeline", stage, "owner")
    errors = [Limited("sensitive response") for _ in range(3)]
    with (patch.object(pipeline, "ChatGroq") as model,
          patch.object(pipeline, "acquire_groq_tpm_slot"),
          patch.object(pipeline, "_invoke_json_model", side_effect=[*errors, decision()]),
          patch.object(pipeline, "fetch_available_groq_models",
                       return_value={"models": [{"id": "primary"}, {"id": "compound"}, {"id": "alternate"}]}),
          patch("app.services.llm_throttle.time.sleep") as sleep):
        value = pipeline._structured_with_recovery("test", "primary", [
            pipeline.SystemMessage(content="Return JSON"), pipeline.HumanMessage(content="job"),
        ], {"configurable": {"emit": events.append}}, timer, pipeline.JobFilterResult, stage)
    assert value.verdict == "open"
    assert [call.args[0] for call in sleep.call_args_list] == [7, 9]
    assert [e["retry_seconds"] for e in events if e["status"] == "retrying"] == [7, 9]
    assert [call.kwargs["model"] for call in model.call_args_list] == ["primary", "alternate"]
    assert any(e["status"] == "fallback" and "alternate" in e["message"] for e in events)
    assert "sensitive response" not in str(events)


def test_transient_failure_without_reset_time_yields_the_durable_worker():
    with (patch.object(pipeline, "ChatGroq"),
          patch.object(pipeline, "acquire_groq_tpm_slot"),
          patch.object(pipeline, "_invoke_json_model", side_effect=TimeoutError()) as attempts,
          patch.object(pipeline, "fetch_available_groq_models", return_value={"models": []}),
          patch("app.services.llm_throttle.time.sleep"),
          pytest.raises(pipeline.CapacityWait) as cooldown):
        pipeline._structured_with_recovery("test", "primary", [
            pipeline.SystemMessage(content="Return JSON"), pipeline.HumanMessage(content="job"),
        ], {"configurable": {"checkpoint": lambda *_: None}},
            pipeline.NodeTimer("daily_pipeline", "filter", "owner"), pipeline.JobFilterResult, "filter")
    assert attempts.call_count == 3
    assert cooldown.value.seconds == 15


def test_long_cooldown_does_not_hammer_each_remaining_posting():
    limited = Limited("Please try again in 1m12.5s.")
    limited.response = None
    jobs = [{"url": URL + str(idx), "jd_markdown": "details " * 30} for idx in range(3)]
    with (patch.object(pipeline, "get_effective_keys", return_value=KEYS),
          patch.object(pipeline, "ChatGroq"),
          patch.object(pipeline, "_invoke_json_model", side_effect=limited) as call,
          patch.object(pipeline, "fetch_available_groq_models", return_value={"models": [{"id": "alt"}]}),
          patch("app.services.llm_throttle.time.sleep") as sleep,
          pytest.raises(pipeline.ProviderUnavailable, match="rate-limited")):
        pipeline.screening_graph.invoke({"user_profile": PROFILE, "extracted_jobs": jobs}, {})
    sleep.assert_not_called()
    assert call.call_count == 2


@pytest.mark.parametrize("field", ["company_verified", "is_good_company", "is_open", "experience_matches"])
def test_legacy_checkpoint_with_contradictory_keep_is_rejected(field):
    old = dict(company_name="Example", role_title="AI Intern", priority_rank=9, reason="Relevant",
               company_verified=True, is_good_company=True, is_open=True, experience_matches=True, keep=True)
    old[field] = False
    state = {"user_profile": PROFILE, "extracted_jobs": [{"url": URL, "jd_markdown": "details " * 30}],
             "verified": {URL: old}}
    with (patch.object(pipeline, "get_effective_keys", return_value=KEYS),
          patch.object(pipeline, "_invoke_json_model") as model):
        assert pipeline.screening_graph.invoke(state, {})["jobs_to_analyze"] == []
        model.assert_not_called()


def test_interactive_run_uses_one_key_read_and_never_sends_digest():
    plan = pipeline.SearchPlanResult(candidate_summary="AI student", search_queries=["AI intern"], social_queries=[])
    analysis = pipeline.JobAnalysisResult(company="Example", title="AI Intern", match_score=88,
                                          compensation="Compensation not mentioned", missing_keywords=[], summary="Fit")
    with (patch.object(run_manager, "_load_profile", return_value=PROFILE),
          patch("app.services.user_keys.get_effective_keys", return_value=KEYS) as load,
          patch.object(pipeline, "get_supabase") as db,
          patch.object(pipeline, "TavilyClient") as tavily,
          patch.object(pipeline, "ChatGroq"),
          patch.object(pipeline, "_invoke_json_model", side_effect=[plan, decision()]),
          patch.object(pipeline, "_analyze_with_recovery", return_value=analysis),
          patch.object(pipeline, "send_daily_digest_email") as email):
        table = db.return_value.table.return_value
        query = table.select.return_value.eq.return_value
        query.execute.return_value.data = []
        query.eq.return_value.limit.return_value.execute.return_value.data = []
        table.insert.return_value.execute.return_value.data = [{"id": "job", "url": URL, "match_score": 88}]
        tavily.return_value.search.return_value = {"results": [{"url": URL, "title": "AI Intern"}]}
        tavily.return_value.extract.return_value = {"results": [{"url": URL, "raw_content": "AI internship " * 20}]}
        result, _ = run_manager._run_workflow_dispatch(
            {"id": "run", "user_id": "owner", "workflow_type": "daily_pipeline",
             "payload": {"send_digest": False}}, lambda _: None,
        )
        assert result["job_ids"] == ["job"]
        assert result["screened_jobs"][0]["job_id"] == "job"
        assert result["email_status"] == "skipped_interactive_search"
        load.assert_called_once_with("owner")
        email.assert_not_called()
        tavily.return_value.extract.assert_called_once_with(urls=[URL])


def test_provider_outage_is_not_an_empty_success():
    with (patch.object(pipeline, "get_effective_keys", return_value=KEYS),
          patch.object(pipeline, "get_supabase") as db,
          patch.object(pipeline, "TavilyClient") as tavily):
        db.return_value.table.return_value.select.return_value.eq.return_value.execute.return_value.data = []
        tavily.return_value.search.side_effect = TimeoutError()
        with pytest.raises(ValueError, match="Search incomplete"):
            pipeline.discover_sources({"user_profile": PROFILE, "search_queries": ["AI intern"]}, {})


def test_missing_role_does_not_launch_an_unrelated_search():
    with patch.object(pipeline, "get_effective_keys", return_value=KEYS), patch.object(pipeline, "ChatGroq") as llm:
        with pytest.raises(ValueError, match="target role"):
            pipeline.draft_search_plan({"user_profile": {"user_id": "owner"}}, {})
        llm.assert_not_called()


def test_empty_extraction_is_not_a_successful_search():
    with (patch.object(pipeline, "get_effective_keys", return_value=KEYS),
          patch.object(pipeline, "TavilyClient") as tavily):
        tavily.return_value.extract.return_value = {"results": [], "failed_results": [{"url": URL}]}
        with pytest.raises(ValueError, match="No readable"):
            pipeline.extract_jds({"user_profile": PROFILE, "search_urls": [URL]}, {})


def test_27_candidates_refill_without_new_search_and_separate_uncertain_roles():
    urls = [f"https://example.org/jobs/{idx}" for idx in range(27)]
    buckets = iter([urls[n:n+6] for n in range(0, 27, 6)])
    plan = pipeline.SearchPlanResult(candidate_summary="Student", search_queries=["AI intern"], social_queries=[])
    decisions = [
        decision(verdict=kind, company_name=f"Employer {idx}", priority_rank=10)
        for idx, kind in enumerate(["uncertain", "unsafe", "closed", "experience", "listing", "role",
                                    "location", "closed", "open", "uncertain", "role", "closed"])
    ]
    analysis = pipeline.JobAnalysisResult(company="Employer 8", title="AI Intern", match_score=88,
                                          compensation="Compensation not mentioned", missing_keywords=[], summary="Fit")
    events = []
    with (patch.object(run_manager, "_load_profile", return_value=PROFILE),
          patch("app.services.user_keys.get_effective_keys", return_value=KEYS),
          patch.object(pipeline, "get_supabase") as db,
          patch.object(pipeline, "TavilyClient") as tavily,
          patch.object(pipeline, "ChatGroq"),
          patch.object(pipeline, "acquire_groq_tpm_slot"),
          patch.object(pipeline, "_invoke_json_model", side_effect=[plan, *decisions]) as model,
          patch.object(pipeline, "_analyze_with_recovery", return_value=analysis) as score,
          patch.object(pipeline, "send_daily_digest_email") as email):
        table = db.return_value.table.return_value
        query = table.select.return_value.eq.return_value
        query.execute.return_value.data = []
        query.eq.return_value.limit.return_value.execute.return_value.data = []
        table.insert.return_value.execute.return_value.data = [{"id": "confirmed", "match_score": 88}]
        client = tavily.return_value
        client.search.side_effect = lambda **kwargs: {"results": [
            {"url": url, "title": "AI Engineer Intern"} for url in next(buckets)]}
        client.extract.side_effect = lambda urls: {"results": [
            {"url": url, "raw_content": "AI Engineer Intern in Bengaluru " * 10} for url in urls]}
        result, _ = run_manager._run_workflow_dispatch(
            {"id": "run", "user_id": "owner", "workflow_type": "daily_pipeline",
             "payload": {"send_digest": False}}, events.append,
        )
    assert any("27 potential postings" in event["message"] for event in events)
    assert client.search.call_count == 5
    batches = [call.kwargs["urls"] for call in client.extract.call_args_list]
    assert list(map(len, batches)) == [8, 4]
    assert not set(batches[0]).intersection(batches[1])
    assert model.call_count == 13  # Plan and 12 unique checks, including the reserve.
    assert result["filter_counts"] == {"open": 1, "uncertain": 2, "closed": 3, "unsafe": 1, "listing": 1,
                                       "experience": 1, "role": 2, "location": 1}
    assert result["job_ids"] == ["confirmed"]
    assert len(result["screened_jobs"]) == 12
    assert {job["url"] for job in result["screened_jobs"]} == set(batches[0] + batches[1])
    assert [j["company"] for j in result["review_jobs"]] == ["Employer 0", "Employer 9"]
    score.assert_called_once()
    email.assert_not_called()


def test_uncertain_listing_is_not_scored_and_confirmed_duplicate_takes_precedence():
    jobs = [{"url": URL + str(i), "jd_markdown": "AI internship " * 20} for i in range(3)]
    state = {"user_profile": PROFILE, "extracted_jobs": jobs, "reserve_urls": [URL + "backup"]}
    with (patch.object(pipeline, "get_effective_keys", return_value=KEYS),
          patch.object(pipeline, "extract_jds") as extract,
          patch.object(pipeline, "_structured_with_recovery", side_effect=[
              decision(verdict="uncertain"), decision(verdict="open"), decision(verdict="uncertain")])):
        result = pipeline.screening_graph.invoke(state, {})
    extract.assert_not_called()
    assert [j["url"] for j in result["jobs_to_analyze"]] == [jobs[1]["url"]]
    assert not result["review_jobs"]


def test_unconfirmed_matches_still_visible_when_reserve_is_unreadable():
    state = {"user_profile": PROFILE, "extracted_jobs": [{"url": URL, "jd_markdown": "AI internship " * 20}],
             "reserve_urls": [URL + "backup"]}
    with (patch.object(pipeline, "get_effective_keys", return_value=KEYS),
          patch.object(pipeline, "extract_jds", side_effect=ValueError("Unreadable")),
          patch.object(pipeline, "_structured_with_recovery", return_value=decision(verdict="uncertain"))):
        result = pipeline.screening_graph.invoke(state, {})
    assert result["jobs_to_analyze"] == []
    assert result["review_jobs"][0]["url"] == URL
    assert result["filter_counts"] == {"uncertain": 1}


def test_resumed_search_retains_review_links_without_publishing_them_as_matches():
    from app.services.search_checkpoint import encode_checkpoint, restore_checkpoint
    run = {"id": "run", "user_id": "owner"}
    state = {"user_profile": PROFILE, "review_jobs": [{"company": "Example", "title": "AI Intern", "url": URL}],
             "screened_jobs": [{"company": "Example", "title": "AI Intern", "url": URL,
                                "verdict": "uncertain", "reason": "Opening status unclear."}],
             "filter_counts": {"uncertain": 1}, "analyzed_jobs": []}
    for step in ("analyze_and_draft", "send_digest_email", "complete"):
        run["result"] = encode_checkpoint(run, step, state)
        restored = restore_checkpoint(run, {})
        assert restored["review_jobs"] == state["review_jobs"]
        assert restored["screened_jobs"] == state["screened_jobs"]
        assert restored["filter_counts"] == {"uncertain": 1}
        assert restored["analyzed_jobs"] == []


def test_interactive_search_preserves_all_eleven_screening_decisions():
    verdicts = ["open", "open", "role", "closed", "listing", "listing", "listing",
                "location", "location", "location", "experience"]
    jobs = [{"url": f"https://example.org/jobs/{i}", "jd_markdown": "private posting text " * 15}
            for i in range(len(verdicts))]
    jobs[2]["discovery_source_url"] = "https://linkedin.com/posts/example"
    jobs[4]["jd_markdown"] = "too short"
    jobs[4]["source_title"] = "Jobs directory"
    decisions = [decision(company_name=f"Employer {i}", verdict=v, reason=f"Reason {i}")
                 for i, v in enumerate(verdicts)]
    state = {"user_profile": PROFILE, "send_digest": False, "extracted_jobs": jobs,
             "verified": {jobs[0]["url"]: decisions[0].model_dump()}}
    events = []
    with (patch.object(pipeline, "get_effective_keys", return_value=KEYS),
          patch.object(pipeline, "_structured_with_recovery", side_effect=decisions[1:4] + decisions[5:]) as model):
        result = pipeline.screening_graph.invoke(state, {"configurable": {"emit": events.append}})
    assert model.call_count == 9
    assert [j["url"] for j in result["jobs_to_analyze"]] == [j["url"] for j in jobs[:2]]
    cards = result["screened_jobs"]
    assert cards == events[-1]["screened_jobs"]
    assert [p["url"] for p in cards] == [j["url"] for j in jobs]
    assert [p["verdict"] for p in cards] == verdicts
    assert all(p["reason"] and "jd_markdown" not in p for p in cards)
    assert cards[2]["discovery_source_url"] == jobs[2]["discovery_source_url"]
    rejected = next(e for e in events if e.get("status") == "reject" and e.get("company") == "Employer 2")
    assert rejected["url"] == jobs[2]["url"]
    assert rejected["discovery_source_url"] == jobs[2]["discovery_source_url"]
    assert "jd_markdown" not in rejected
    assert cards[4]["title"] == "Jobs directory"
    assert cards[-1]["reason"] == "Reason 10"


def test_directory_expands_one_level_and_never_scores_the_collection():
    directory = "https://example.org/internships/ai"
    markdown = "30 internships in Bangalore\n" + "\n".join(
        f"[AI Engineer Intern {i}](https://example.org/jobs/{i})" for i in range(7)
    )
    state = {"user_profile": PROFILE, "search_urls": [directory], "known_urls": ["https://example.org/jobs/0"]}
    with (patch.object(pipeline, "get_effective_keys", return_value=KEYS),
          patch.object(pipeline, "TavilyClient") as tavily,
          patch.object(pipeline, "_structured_with_recovery", return_value=decision()) as llm):
        def extract(urls):
            if urls == [directory]:
                return {"results": [{"url": directory, "raw_content": markdown}]}
            assert len(urls) == 3 and "https://example.org/jobs/0" not in urls
            return {"results": [{"url": url, "raw_content": "AI Engineer Intern " * 20} for url in urls]}
        tavily.return_value.extract.side_effect = extract
        state.update(pipeline.extract_jds(state, {}))
        result = pipeline.screening_graph.invoke(state, {})
        assert tavily.return_value.extract.call_count == 2
        assert llm.call_count == 3
        assert result["filter_counts"] == {"open": 3, "listing": 1}
        assert all(j["url"] != directory for j in result["jobs_to_analyze"])


def test_distinct_requisitions_rank_before_the_scoring_cap():
    assert posting_key("https://boards.greenhouse.io/a/jobs/123?ref=one") == posting_key(
        "https://job-boards.greenhouse.io/a/jobs/123")
    jobs = [{"url": f"https://example.org/jobs/{i}", "jd_markdown": "AI Intern " * 20} for i in range(7)]
    decisions = [decision(priority_rank=rank, location=city) for rank, city in
                 [(6, "Bangalore"), (10, "Pune"), (8, "Chennai"), (5, "Mumbai"),
                  (7, "Remote"), (4, "Delhi"), (3, "Hyderabad")]]
    with (patch.object(pipeline, "get_effective_keys", return_value=KEYS),
          patch.object(pipeline, "_structured_with_recovery", side_effect=decisions)):
        result = pipeline.screening_graph.invoke({"user_profile": PROFILE, "send_digest": False,
                                      "extracted_jobs": jobs, "saved_roles": [("example", "ai intern")]}, {})
    assert [j["priority_rank"] for j in result["jobs_to_analyze"]] == [10, 8, 7, 6, 5]
    assert [j["priority_rank"] for j in result["scoring_backlog"]] == [4, 3]


def test_manual_paste_survives_existing_url_and_long_provider_content():
    paste = "Specific requirements " + "a" * 15000 + " final question"
    with patch.object(pipeline, "get_supabase") as db, patch.object(pipeline, "_run_keys", return_value=KEYS), \
            patch.object(pipeline, "TavilyClient") as client, patch.object(pipeline, "_http_extract_text", return_value=""):
        query = db.return_value.table.return_value.select.return_value.eq.return_value.eq.return_value
        query.limit.return_value.execute.return_value.data = [{"id": "existing", "jd_markdown": "old"}]
        client.return_value.extract.return_value = {"results": [{"url": URL, "raw_content": "x" * 16000}]}
        result = pipeline.extract_manual_job({"user_profile": PROFILE, "manual_application_url": URL,
                                              "manual_jd_text": paste}, {})
    text = result["jobs_to_analyze"][0]["jd_markdown"]
    assert paste in text and "x" * 100 in text
    assert "Specific requirements" in pipeline._posting_excerpt(text, 5000)
