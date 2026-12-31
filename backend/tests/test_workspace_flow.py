import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app import main
from app.graphs import job_chat
from app.graphs.resume_tailor import _route_a4_fit, _route_groundedness


def test_chat_graph_streams_sources_and_persists_one_completed_turn():
    tables = {}
    for name, rows in {
        "job_matches": {"title": "Engineer", "company": "Example", "jd_markdown": "Build a search service"},
        "resumes": [{"name": "Job-specific resume", "extracted_text": "Built catalog search."}],
        "application_answers": [{"question": "Describe your project", "final_answer": "Catalog search"}],
        "chat_messages": [{"role": "user", "content": "My most recent correction"}],
    }.items():
        query = MagicMock()
        for method in ("select", "eq", "neq", "order", "limit", "single", "insert"):
            getattr(query, method).return_value = query
        query.execute.return_value.data = rows
        tables[name] = query
    db = MagicMock()
    db.table.side_effect = tables.__getitem__
    keys = SimpleNamespace(groq_api_key="fixture", groq_model="fixture", voyage_api_key="fixture",
                           upstash_vector_rest_url="fixture", upstash_vector_rest_token="fixture")

    async def model_stream(messages):
        prompt = "\n".join(m.content for m in messages)
        assert "Built catalog search" in prompt and "My most recent correction" in prompt
        assert "Search project" in prompt and "Describe your project" in messages[-1].content
        yield SimpleNamespace(content="My answer")

    async def run():
        return [event async for event in job_chat.stream_job_chat("user", "job", "Make it concise", "Describe your project")]

    with patch.object(job_chat, "get_supabase", return_value=db), patch.object(job_chat, "get_effective_keys", return_value=keys), patch.object(
        job_chat, "embed_query", return_value=[0.1]
    ), patch.object(job_chat, "query_kb_vectors", return_value=[{"id": "p", "title": "Search project", "content": "Built an index"}]), patch.object(
        job_chat, "ChatGroq"
    ) as model:
        model.return_value.astream = model_stream
        events = asyncio.run(run())

    assert any(e.get("sources") == [{"id": "p", "title": "Search project"}] for e in events)
    assert {"type": "token", "token": "My answer"} in events
    assert events[-1]["detail"] == "Reply saved"
    turns = [call.args[0] for call in tables["chat_messages"].insert.call_args_list]
    assert [t["role"] for t in turns] == ["user", "assistant"]
    assert all(t["job_match_id"] == "job" and t["user_id"] == "user" for t in turns)
    tables["resumes"].eq.assert_any_call("job_match_id", "job")
    tables["chat_messages"].order.assert_any_call("created_at", desc=True)


def test_exhausted_resume_cannot_publish():
    assert _route_groundedness({"revision_count": 3, "grounded_score": "fail"}) == "stop"
    assert _route_a4_fit({"revision_count": 3, "a4_fit": False}) == "stop"
    assert _route_a4_fit({"revision_count": 3, "a4_fit": True}) == "store"


def test_save_review_checks_job_ownership_and_recovers_a_retried_insert(rest_db):
    rest_db.rows["job_matches"].extend([
        {"id": "foreign", "user_id": "other"}, {"id": "job", "user_id": "user"},
    ])
    payload = main.NewAnswer(id=uuid4(), question="A project?", final_answer="My answer")
    with patch.object(main, "get_supabase", return_value=rest_db.client):
        with pytest.raises(HTTPException) as exc:
            main.add_reviewed_answer("foreign", payload, "user")
        assert exc.value.status_code == 404
        assert all(req.method == "GET" for req in rest_db.requests)

        first = main.add_reviewed_answer("job", payload, "user")
        assert main.add_reviewed_answer("job", payload, "user") == first
        lookup = rest_db.requests[-1].url
        assert lookup.path.endswith("/application_answers")
        assert lookup.params["id"] == f"eq.{payload.id}"
        assert lookup.params["user_id"] == "eq.user"
        assert lookup.params["job_match_id"] == "eq.job"

        changed = payload.model_copy(update={"final_answer": "A different answer"})
        with pytest.raises(HTTPException) as conflict:
            main.add_reviewed_answer("job", changed, "user")
        assert conflict.value.status_code == 409
    row, = rest_db.rows["application_answers"]
    assert row == first["answer"]
    assert row["job_match_id"] == "job" and row["user_id"] == "user"
    assert row["final_answer"] == "My answer"


def test_manual_graph_opens_existing_match_without_calling_a_model():
    from app.graphs import daily_pipeline

    db = MagicMock()
    saved_job = {"id": "existing-job", "company": "Example", "title": "Search Engineer"}
    query = db.table.return_value.select.return_value.eq.return_value.eq.return_value.limit.return_value
    query.execute.return_value.data = [saved_job]
    with patch.object(daily_pipeline, "get_supabase", return_value=db), patch.object(daily_pipeline, "ChatGroq") as model:
        result = daily_pipeline.manual_job_graph.invoke({
            "user_profile": {"user_id": "user"}, "manual_application_url": "https://example.test/search",
        })
    assert result["analyzed_jobs"] == [saved_job]
    model.assert_not_called()


def test_saved_job_backfills_drafts_from_public_form_labels():
    from app.graphs import daily_pipeline

    db = MagicMock()
    jobs = db.table.return_value
    saved_job = {
        "id": "existing-job", "company": "Example", "title": "Search Engineer",
        "jd_markdown": "The role builds search systems and indexes. " * 5,
    }
    jobs.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data = [saved_job]
    jobs.select.return_value.eq.return_value.execute.return_value.data = [saved_job]
    jobs.select.return_value.eq.return_value.eq.return_value.execute.return_value.data = []
    analysis = daily_pipeline.JobAnalysisResult(
        company="Example", title="Search Engineer", compensation="Not listed",
        match_score=86, missing_keywords=[], summary="Relevant project experience.",
    )
    form = """
        <label for="skills">Your skills and <strong>AI tools</strong>*</label><textarea id="skills"></textarea>
        <label for="email">Email address</label><input id="email">
    """
    draft = daily_pipeline.ApplicationDrafts(
        extracted_questions=["Your skills and AI tools"], draft_answers=["I built an AI search project with Python."],
    )
    keys = SimpleNamespace(groq_api_key="fixture", groq_model="fixture", voyage_api_key="", tavily_api_key="")
    with (
        patch.object(daily_pipeline, "get_supabase", return_value=db),
        patch.object(daily_pipeline, "get_effective_keys", return_value=keys),
        patch("app.services.url_guard.safe_http_get", return_value=SimpleNamespace(status_code=200, text=form)),
        patch.object(daily_pipeline, "_analyze_with_recovery", side_effect=[analysis, draft]) as analyze,
    ):
        result = daily_pipeline.manual_job_graph.invoke({
            "user_profile": {"user_id": "user"},
            "manual_application_url": "https://example.test/search",
            "refresh_application_answers": True,
        })
    assert result["analyzed_jobs"][0]["id"] == "existing-job"
    assert analyze.call_args.args[-1] is daily_pipeline.ApplicationDrafts
    record = jobs.insert.call_args.args[0]
    assert record["job_match_id"] == "existing-job"
    assert record["question"] == "Your skills and AI tools"
    assert record["draft_answer"] == "I built an AI search project with Python."


@pytest.mark.parametrize("invalid_responses", [0, 1, 2])
def test_pasted_job_reaches_shared_analysis_without_discovery_filter(invalid_responses):
    from app.graphs import daily_pipeline

    class InvalidGroqJSON(Exception):
        status_code = 400
        body = {"error": {"code": "json_validate_failed", "failed_generation": "private provider payload"}}

    db = MagicMock()
    jobs = db.table.return_value
    jobs.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data = []
    jobs.select.return_value.eq.return_value.execute.return_value.data = []
    jobs.insert.return_value.execute.return_value.data = [{"id": "new-job"}]
    analysis = daily_pipeline.JobAnalysisResult(company="Example", title="Engineer", compensation="Paid",
                                                match_score=86, missing_keywords=[], summary="Relevant project experience.")
    keys = SimpleNamespace(groq_api_key="fixture", groq_model="fixture", voyage_api_key="")
    events = []
    with patch.object(daily_pipeline, "get_supabase", return_value=db), patch.object(
        daily_pipeline, "get_effective_keys", return_value=keys
    ), patch.object(daily_pipeline, "ChatGroq") as models, patch.object(
        daily_pipeline, "acquire_groq_tpm_slot", return_value=0
    ), patch.object(
        daily_pipeline, "fetch_available_groq_models",
        return_value={"models": [{"id": "fixture"}, {"id": "catalog-fallback"}]},
    ) as catalog, patch.object(
        daily_pipeline, "_invoke_json_model",
        side_effect=[InvalidGroqJSON()] * invalid_responses + [analysis],
    ) as invoke_model:
        result = daily_pipeline.manual_job_graph.invoke({
            "user_profile": {"user_id": "user"},
            "manual_jd_text": "Search Engineer. Build an index over product descriptions. " * 3,
        }, config={"configurable": {"emit": events.append}})
    assert invoke_model.call_count == invalid_responses + 1
    assert invoke_model.call_args.args[1] is daily_pipeline.JobAnalysisResult
    assert catalog.call_count == int(invalid_responses == 2)
    if invalid_responses == 2:
        assert models.call_args.kwargs["model"] == "catalog-fallback"
    assert "private provider payload" not in str(events)
    assert result["analyzed_jobs"][0]["id"] == "new-job"
    assert any(e.get("job_id") == "new-job" for e in events)


def test_unsupported_resume_claims_do_not_pass_on_keyword_overlap():
    from app.graphs.resume_tailor import StructuredResumeData, _unsupported_claims

    cv = StructuredResumeData.model_validate({
        "skills": [{"label": "Languages", "details": "Java, Python, C++"}],
        "projects": [{"name": "Index", "tech_stack": "Redis, Rust", "highlights": ["Cut latency by 45%."]}],
    })
    source = "JavaScript, Python, C++. Used Redis. Cut latency by 15%."
    assert _unsupported_claims(cv, source) == ["Java", "Rust", "45%"]
    assert not _unsupported_claims(cv, source + " Java and Rust. Cut latency by 45%.")


def test_form_questions_require_actual_prompt_and_skip_private_fields():
    from app.graphs.daily_pipeline import _ApplicationFormParser, _filter_grounded_questions

    form = _ApplicationFormParser()
    form.feed('<label for="a">Why this team?</label><input id="a" type="text">'
              '<textarea aria-label="Enter your email address"></textarea>'
              '<input type="hidden" aria-label="Not for users">')
    assert form.questions() == ["Why this team?"]
    pairs = _filter_grounded_questions(["Why this team?", "Why this project?", "Describe your Python skills?"],
                                       ["Yes", "No", "No"], "Why this team? Python skills required.")
    assert pairs == [("Why this team?", "Yes")]
