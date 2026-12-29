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


def decision(**overrides):
    fields = dict(company_name="Example", role_title="AI Intern", company_verified=True, is_good_company=True,
                  company_tier="Startup", is_open=True, location="Bangalore", posting_year="Not listed",
                  experience_matches=True, priority_rank=9, keep=True, reason="Relevant")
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
    assert value.keep
    assert [call.args[0] for call in sleep.call_args_list] == [7, 9]
    assert [e["retry_seconds"] for e in events if e["status"] == "retrying"] == [7, 9]
    assert [call.kwargs["model"] for call in model.call_args_list] == ["primary", "alternate"]
    assert any(e["status"] == "fallback" and "alternate" in e["message"] for e in events)
    assert "sensitive response" not in str(events)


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
        pipeline.filter_jobs({"user_profile": PROFILE, "extracted_jobs": jobs}, {})
    sleep.assert_not_called()
    assert call.call_count == 2


@pytest.mark.parametrize("field", ["company_verified", "is_good_company", "is_open", "experience_matches"])
def test_contradictory_keep_is_rejected(field):
    state = {"user_profile": PROFILE, "extracted_jobs": [{"url": URL, "jd_markdown": "details " * 30}]}
    with (patch.object(pipeline, "get_effective_keys", return_value=KEYS),
          patch.object(pipeline, "ChatGroq"),
          patch.object(pipeline, "_invoke_json_model", return_value=decision(**{field: False}))):
        assert pipeline.filter_jobs(state, {})["jobs_to_analyze"] == []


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
        table.insert.return_value.execute.return_value.data = [{"id": "job", "match_score": 88}]
        tavily.return_value.search.return_value = {"results": [{"url": URL, "title": "AI Intern"}]}
        tavily.return_value.extract.return_value = {"results": [{"url": URL, "raw_content": "AI internship " * 20}]}
        result, _ = run_manager._run_workflow_dispatch(
            {"id": "run", "user_id": "owner", "workflow_type": "daily_pipeline",
             "payload": {"send_digest": False}}, lambda _: None,
        )
        assert result["job_ids"] == ["job"]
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
            pipeline.discover_jobs({"user_profile": PROFILE, "search_queries": ["AI intern"]}, {})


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
