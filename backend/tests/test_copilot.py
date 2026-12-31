import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.graphs.copilot import CopilotState, Decision, next_step, propose, resolve_target
from app.graphs.daily_pipeline import discover_sources


@pytest.mark.parametrize("partial", [True, False])
def test_chat_waits_and_falls_back_only_before_streaming(partial):
    from app.graphs import copilot

    class Limited(Exception):
        status_code = 429
        response = SimpleNamespace(headers={"retry-after": "6"})

    calls = []
    events = []

    class Model:
        def __init__(self, **kwargs):
            calls.append(kwargs["model"])

        async def astream(self, _prompt):
            if partial:
                yield SimpleNamespace(content="partial")
            if calls[-1] == "primary":
                raise Limited()
            yield SimpleNamespace(content="answer")

    turn = CopilotState(user_id="owner", conversation_id="thread", message="Which skills?")
    keys = SimpleNamespace(groq_api_key="fixture", groq_model="primary")
    with (patch.object(copilot, "get_effective_keys", return_value=keys),
          patch.object(copilot, "routing_models", return_value=["primary", "backup"]),
          patch.object(copilot, "ChatGroq", Model),
          patch("app.graphs.copilot.asyncio.sleep") as sleep):
        if partial:
            with pytest.raises(Limited):
                asyncio.run(copilot.respond(turn, events.append))
            sleep.assert_not_called()
            assert calls == ["primary"]
        else:
            assert asyncio.run(copilot.respond(turn, events.append)) == {"result": "answer"}
            sleep.assert_awaited_once_with(6)
            assert calls == ["primary", "primary", "backup"]
        assert len([e for e in events if e["type"] == "token"]) == 1


@pytest.mark.parametrize("status", ["pending", "rejected", "cancelled", "succeeded", "running", "queued", "failed"])
def test_search_followups_never_approve_duplicate_or_restart_when_only_viewing(status):
    from app.graphs import copilot
    from app.graphs.copilot_state import ChatSearch

    approved = status not in {"pending", "rejected"}
    search = ChatSearch(proposal_id="p", run_id="r" if approved else "", status=status, immediate=True)
    intent = "show_search" if status == "failed" else "continue_search"
    state = CopilotState(user_id="me", conversation_id="thread", message="show results" if status == "failed" else "continue",
                         recent_search=search, decision=Decision(intent=intent))
    events = []
    with patch.object(copilot, "resume_chat_search") as resume:
        copilot.continue_search(state, events.append)
    resume.assert_not_called()
    assert events[-1]["type"] == "token"
    assert not any(e["type"] == "proposal" for e in events)
    assert any(e.get("run_id") == "r" for e in events) == (approved and status != "cancelled")


@pytest.mark.parametrize("key", ["", "tvly-test"])
def test_discovery_reports_whether_tavily_was_used(key):
    with (
        patch("app.graphs.daily_pipeline.get_effective_keys",
              return_value=SimpleNamespace(tavily_api_key=key, apify_api_token="")),
        patch("app.graphs.daily_pipeline.get_supabase") as db,
        patch("app.graphs.daily_pipeline.TavilyClient") as tavily,
    ):
        db.return_value.table.return_value.select.return_value.eq.return_value.execute.return_value.data = []
        tavily.return_value.search.return_value = {"results": []}
        events = []
        discover_sources(
            {"user_profile": {"user_id": "owner", "target_roles": ["AI Engineer"]}, "channels": ["tavily"], "search_queries": ["software jobs"]},
            {"configurable": {"emit": events.append}},
        )
    provider_events = [event for event in events if event.get("provider") == "tavily"]
    if key:
        assert tavily.call_count == 2
        searches = tavily.return_value.search.call_args_list
        assert len(searches) == 5
        recent = [call.kwargs for call in searches if call.kwargs["start_date"]]
        assert len(recent) == 4
        assert any(query["include_domains"] is None for query in recent)
        boards = [set(query["include_domains"] or []) for query in recent]
        assert any({"weekday.works", "instahyre.com", "carrerlift.in"} <= group for group in boards)
        assert any("greenhouse.io" in group for group in boards)
        assert any("wellfound.com" in group for group in boards)
        fallback, = [call.kwargs for call in searches if not call.kwargs["start_date"]]
        assert fallback["include_domains"] is None
        assert '"AI Engineer"' in fallback["query"]
        assert provider_events[-1]["message"] == "Tavily returned 0 potential postings."
    else:
        tavily.assert_not_called()
        assert provider_events[-1]["message"] == "Tavily skipped: no saved key."


@pytest.mark.parametrize("owned", [True, False])
def test_delete_chat_filters_by_conversation_and_owner(owned):
    from app.main import delete_copilot_conversation

    conversation_id = uuid4()
    user_id = str(uuid4())
    db = MagicMock()
    query = db.table.return_value.delete.return_value
    query.eq.return_value = query
    query.execute.return_value.data = [{"id": str(conversation_id)}] if owned else []
    with patch("app.main.get_supabase", return_value=db):
        if owned:
            assert delete_copilot_conversation(conversation_id, user_id) == {"deleted": True}
        else:
            with pytest.raises(HTTPException) as error:
                delete_copilot_conversation(conversation_id, user_id)
            assert error.value.status_code == 404
    assert query.eq.call_args_list == [
        (("id", str(conversation_id)), {}),
        (("user_id", user_id), {}),
    ]


def test_conversation_history_returns_recent_messages_in_turn_order():
    from app.main import list_conversation_messages

    conversation_id = uuid4()
    db = MagicMock()
    owner_query, history_query, proposal_query = MagicMock(), MagicMock(), MagicMock()
    db.table.side_effect = {
        "copilot_conversations": owner_query,
        "copilot_messages": history_query,
        "copilot_proposals": proposal_query,
    }.__getitem__
    for query in (owner_query, history_query, proposal_query):
        for method in ("select", "eq", "order", "limit", "in_", "range"):
            getattr(query, method).return_value = query
    owner_query.execute.return_value.data = [{"id": str(conversation_id)}]
    history_query.execute.return_value.data = [
        {"role": "assistant", "proposal_id": "latest"},
        {"role": "user", "proposal_id": None},
    ]
    proposal_query.execute.return_value.data = [{"id": "latest", "status": "applied"}]
    with patch("app.main.get_supabase", return_value=db):
        result = list_conversation_messages(conversation_id, "owner")
    assert result["conversation"]["id"] == str(conversation_id)
    messages = result["messages"]
    assert [message["role"] for message in messages] == ["user", "assistant"]
    assert messages[-1]["proposal"]["status"] == "applied"
    assert history_query.order.call_args_list == [
        (("created_at",), {"desc": True}),
        (("sequence",), {"desc": True}),
        (("id",), {"desc": True}),
    ]
    proposal_query.in_.assert_called_once_with("id", ["latest"])
    history_query.range.assert_called_once_with(0, 100)

    with patch("app.main.get_supabase", return_value=db):
        first_page = list_conversation_messages(conversation_id, "owner", limit=1)
    assert first_page["next_offset"] == 1
    assert [message["role"] for message in first_page["messages"]] == ["assistant"]
    history_query.range.assert_called_with(0, 1)


def test_target_resolution_requires_confident_owned_match():
    jobs = [{"id": "owned", "company": "Acme", "title": "Engineer"}]
    assert resolve_target(Decision(job_match_id="owned", target_confident=True), jobs) == "owned"
    assert resolve_target(Decision(job_match_id="owned", target_confident=False), jobs) is None
    assert resolve_target(Decision(job_match_id="other", target_confident=True), jobs) is None
    assert resolve_target(Decision(job_match_id="", target_confident=True), jobs) is None


def test_proposal_requires_selected_owned_job_and_never_applies_it(rest_db):
    jobs = rest_db.rows["job_matches"]
    jobs.extend([
        {"id": "other", "user_id": "someone-else", "company": "Beta", "title": "Dev", "status": "new"},
        {"id": "selected", "user_id": "person", "company": "Acme", "title": "Engineer", "status": "saved"},
    ])
    state = CopilotState(
        user_id="person", conversation_id="chat", message="mark applied", job_match_id="other",
        decision=Decision(intent="set_status", job_match_id="other", status="applied"),
    )
    events = []
    with patch("app.graphs.copilot.get_supabase", return_value=rest_db.client):
        assert next_step(state) == "propose"
        propose(state, events.append)
        assert not rest_db.rows["copilot_proposals"]
        assert not any(e["type"] == "proposal" for e in events)

        # The selected job, not the router's other job, is proposed for review.
        state.job_match_id = "selected"
        result = propose(state, events.append)
    assert result["result"].startswith("Review")
    record, = rest_db.rows["copilot_proposals"]
    assert record["user_id"] == "person" and record["job_match_id"] == "selected"
    assert record["payload"] == {"status": "applied"}
    assert record["conversation_id"] == "chat"
    assert next(e for e in events if e["type"] == "proposal")["proposal"]["id"] == record["id"]
    assert [row["status"] for row in jobs] == ["new", "saved"]


@pytest.mark.parametrize(("message", "intent"), [
    ("Summarize my top matches", "answer"),
    ("What is an informational interview?", "general_question"),
])
def test_stream_copilot_persists_non_null_activity_for_both_turns(message, intent):
    import asyncio
    from app.graphs import copilot

    tables = {}
    for name, data in {
        "copilot_conversations": [{"id": "chat-1", "title": "New chat", "job_match_id": None}],
        "job_matches": [{"id": "job-1", "company": "Acme", "title": "Engineer", "status": "new", "match_score": 90, "summary": "AI role", "missing_keywords": [], "jd_markdown": "Build systems"}],
        "copilot_messages": [],
        "user_profiles": {"target_roles": [], "preferred_locations": [], "years_experience": 0, "resume_text": "Python"},
        "resumes": [],
    }.items():
        q = MagicMock()
        for m in ("select", "eq", "is_", "order", "limit", "maybe_single", "insert", "update"):
            getattr(q, m).return_value = q
        q.execute.return_value.data = data
        tables[name] = q

    db = MagicMock()
    db.table.side_effect = tables.__getitem__
    keys = SimpleNamespace(groq_api_key="gsk_fixture", groq_model="openai/gpt-oss-120b",
                           voyage_api_key="", upstash_vector_rest_url="", upstash_vector_rest_token="")

    class FakeModel:
        def __init__(self, **kw):
            pass

        def bind_tools(self, tools, *, tool_choice):
            assert tools == [copilot.RouteRequest]
            assert tool_choice == "RouteRequest"
            runner = MagicMock()
            runner.invoke.return_value = SimpleNamespace(tool_calls=[
                {"name": "RouteRequest", "args": {"intent": intent}},
            ])
            return runner

        async def astream(self, _prompt):
            yield SimpleNamespace(content="Here is your match summary.")

    async def collect():
        return [e async for e in copilot.stream_copilot("user-1", message, None, "chat-1")]

    with patch.object(copilot, "get_supabase", return_value=db), patch.object(
        copilot, "get_effective_keys", return_value=keys
    ), patch.object(copilot, "ChatGroq", FakeModel), patch.object(
        copilot, "fetch_available_groq_models", return_value={"models": [{"id": "llama-3.1-8b-instant"}]},
    ):
        asyncio.run(collect())

    inserted_rows = [call.args[0] for call in tables["copilot_messages"].insert.call_args_list]
    assert len(inserted_rows) == 2
    assert inserted_rows[0]["id"] == inserted_rows[1]["turn_id"]
    assert inserted_rows[0]["activity"] == []
    assert inserted_rows[0]["proposal_id"] is None
    assert isinstance(inserted_rows[1]["activity"], list) and len(inserted_rows[1]["activity"]) > 0
    update_payload = tables["copilot_conversations"].update.call_args.args[0]
    assert update_payload["title"] == message
    if intent == "general_question":
        tables["user_profiles"].select.assert_not_called()
        tables["resumes"].select.assert_not_called()


@pytest.mark.parametrize(("message", "intent"), [("Greetings, JobCopilot!", "greeting"), ("I could use some help", "help")])
def test_model_tool_routes_openers_to_text_only(message, intent):
    from app.graphs import copilot

    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.order.return_value.limit.return_value.execute.return_value.data = []
    history_query = db.table.return_value.select.return_value.eq.return_value.eq.return_value
    history_query.order.return_value = history_query
    history_query.limit.return_value.execute.return_value.data = []
    with (
        patch.object(copilot, "get_supabase", return_value=db),
        patch.object(copilot, "get_effective_keys", return_value=SimpleNamespace(groq_api_key="gsk_fixture")),
        patch.object(copilot, "_ROUTER_CACHE", {}),
        patch.object(copilot, "fetch_available_groq_models", return_value={
            "models": [{"id": "openai/gpt-oss-20b"}, {"id": "llama-3.1-8b-instant"}],
        }) as catalog,
        patch.object(copilot, "ChatGroq") as model,
    ):
        tool = model.return_value.bind_tools.return_value
        tool.invoke.return_value = SimpleNamespace(tool_calls=[{"name": "RouteRequest", "args": {"intent": intent}}])
        events = list(copilot.copilot_graph.stream({"user_id": "u", "conversation_id": "chat", "message": message},
                                                  stream_mode="custom"))
    catalog.assert_called_once_with("gsk_fixture")
    assert model.call_args.kwargs["model"] == "llama-3.1-8b-instant"
    assert message in tool.invoke.call_args.args[0][-1].content
    assert not any(event["type"] == "suggestions" for event in events)
    reply = "".join(event.get("token", "") for event in events)
    if intent == "greeting":
        assert reply == "Hi! How can I help?"
    else:
        assert "recent tasks" in reply


def test_review_tasks_reads_owned_runs_after_tool_routes_it():
    from app.graphs import copilot

    with (
        patch.object(copilot, "get_supabase"),
        patch.object(copilot, "get_effective_keys", return_value=SimpleNamespace(groq_api_key="gsk_fixture")),
        patch.object(copilot, "classify_request", return_value=(
            copilot.RouteRequest(intent="review_tasks"), "llama-3.1-8b-instant",
        )) as router,
        patch.object(copilot, "list_user_runs", return_value=[
            {"workflow_type": "tailor_resume", "status": "queued"},
        ]) as runs,
    ):
        result = copilot.copilot_graph.invoke(
            {"user_id": "u", "conversation_id": "chat", "message": "Review tasks"},
        )
    runs.assert_called_once_with("u", limit=5)
    router.assert_called_once()
    assert "Resume tailoring · queued" in result["result"]


def test_router_skips_unlisted_models_and_falls_back_after_invalid_tool_args():
    from app.graphs import copilot

    with (
        patch.object(copilot, "_ROUTER_CACHE", {}),
        patch.object(copilot, "fetch_available_groq_models", return_value={
            "models": [{"id": "openai/gpt-oss-120b"}, {"id": "openai/gpt-oss-20b"}],
        }),
        patch.object(copilot, "ChatGroq") as model,
    ):
        model.return_value.bind_tools.return_value.invoke.side_effect = [
            SimpleNamespace(tool_calls=[{"name": "RouteRequest", "args": {}}]),
            SimpleNamespace(tool_calls=[{"name": "RouteRequest", "args": {"intent": "general_question"}}]),
        ]
        decision, used_model = copilot.classify_request("gsk_fixture", [])
    assert [call.kwargs["model"] for call in model.call_args_list] == ["openai/gpt-oss-20b", "openai/gpt-oss-120b"]
    assert used_model == "openai/gpt-oss-120b"
    assert decision.intent == "general_question"


def test_search_with_missing_role_asks_before_creating_a_proposal():
    from app.graphs import copilot

    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value.data = {}
    with patch.object(copilot, "get_supabase", return_value=db), patch.object(copilot, "enqueue_or_get_run") as enqueue:
        events = []
        result = copilot.propose(CopilotState(
            user_id="user", conversation_id="chat", message="Find jobs",
            decision=Decision(intent="find_jobs"),
        ), events.append)
    enqueue.assert_not_called()
    db.table.return_value.insert.assert_not_called()
    assert result["clarification"].field == "target_roles"
    assert next(event for event in events if event["type"] == "clarification")["request"]["field"] == "target_roles"


def test_router_catalog_is_key_scoped_and_expires():
    from app.graphs import copilot

    with (patch.object(copilot, "_ROUTER_CACHE", {}),
          patch.object(copilot, "time") as clock,
          patch.object(copilot, "fetch_available_groq_models",
                       return_value={"models": [{"id": "small"}]}) as fetch):
        clock.monotonic.return_value = 1
        assert copilot.routing_models("first") == ["small"]
        assert copilot.routing_models("first") == ["small"]
        fetch.assert_called_once_with("first")
        copilot.routing_models("second")
        clock.monotonic.return_value = 302
        copilot.routing_models("first")
        assert fetch.call_count == 3


def test_long_context_keeps_selected_answer_and_latest_turn():
    from app.graphs import copilot

    data = {"user_profiles": {"resume_text": "cv" * 2000}, "resumes": [],
            "application_answers": [{"question": "Why?", "final_answer": "saved-answer"}],
            "job_matches": [{"jd_markdown": "x" * 2800, "summary": "y" * 2500}]}
    tables = {}
    for table, result in data.items():
        query = MagicMock()
        for method in ("select", "eq", "limit", "maybe_single", "order", "is_"):
            getattr(query, method).return_value = query
        query.execute.return_value.data = result
        tables[table] = query
    db = MagicMock()
    db.table.side_effect = tables.__getitem__
    turn = CopilotState(user_id="u", conversation_id="c", message="Improve that answer",
                        job_match_id="7", candidate_jobs=[{"id": str(i), "title": "AI" * 100} for i in range(8)],
                        recent_history=[{"role": "assistant", "content": "A" * 500}] * 5 +
                                       [{"role": "user", "content": "latest-turn"}])
    with (patch.object(copilot, "get_supabase", return_value=db),
          patch.object(copilot, "get_effective_keys"),
          patch.object(copilot, "is_vector_configured", return_value=True),
          patch.object(copilot, "embed_query"),
          patch.object(copilot, "query_kb_vectors", return_value=[{"id": "1", "title": "KB", "content": "x"*500}]*3)):
        result = copilot.load_context(turn, lambda _: None)["context"]
    assert len(result) <= 7500
    assert "saved-answer" in result and "latest-turn" in result
    assert "</untrusted_job_description>" in result and "</untrusted_kb_evidence>" in result


@pytest.mark.parametrize("locations,expected", [(["Pune"], ["Pune"]), ([], []), (None, ["Bangalore"])])
def test_search_location_override_is_run_local(locations, expected):
    profile = {"target_roles": ["AI"], "preferred_locations": ["Bangalore"]}
    db = MagicMock()
    table = db.table.return_value
    table.select.return_value.eq.return_value.maybe_single.return_value.execute.return_value.data = profile
    table.insert.return_value.execute.return_value.data = [{"id": "proposal"}]
    turn = CopilotState(user_id="u", conversation_id="c", message="Search",
                        decision=Decision(intent="find_jobs", search_locations=locations))
    with patch("app.graphs.copilot.get_supabase", return_value=db):
        propose(turn, lambda _: None)
    assert table.insert.call_args.args[0]["payload"]["preferred_locations"] == expected
    assert profile["preferred_locations"] == ["Bangalore"]
    table.update.assert_not_called()


@pytest.mark.parametrize("message", ["Hi!", "  Hello 👋", "Good morning."])
def test_standalone_greeting_is_local(message):
    from app.graphs import copilot

    with patch.object(copilot, "get_supabase") as db, patch.object(copilot, "get_effective_keys") as keys:
        result = copilot.copilot_graph.invoke({"message": message, "user_id": "u", "conversation_id": "chat"})
    assert result["result"] == "Hi! How can I help?"
    db.assert_not_called()
    keys.assert_not_called()
    assert copilot._entry_step(copilot.CopilotState(
        message=message + " find jobs", user_id="u", conversation_id="chat"
    )) == "restore_conversation"


def test_interrupted_workspace_turn_keeps_prompt_and_partial_reply():
    from app.graphs import copilot

    db = MagicMock()
    query = db.table.return_value
    for op in ("select", "eq", "limit", "insert"):
        getattr(query, op).return_value = query
    query.execute.return_value.data = [{"title": "New chat"}]
    turn_id = str(uuid4())

    async def broken(*args, **kwargs):
        assert query.insert.call_args.args[0]["content"] == "my request"
        yield "custom", {"type": "token", "token": "Partial"}
        raise TimeoutError

    async def consume():
        async for _ in copilot.stream_copilot("owner", "my request", None, "conversation", turn_id):
            pass

    with patch.object(copilot, "get_supabase", return_value=db), patch.object(
        copilot.copilot_graph, "astream", new=broken
    ), pytest.raises(TimeoutError):
        asyncio.run(consume())
    prompt, reply = [call.args[0] for call in query.insert.call_args_list]
    assert prompt["turn_id"] == reply["turn_id"] == turn_id
    assert reply["content"] == "Partial\n\n[Reply interrupted]"


def test_empty_model_stream_does_not_report_completion():
    from app.graphs import copilot

    async def empty(prompt):
        yield SimpleNamespace(content="")

    turn = CopilotState(user_id="owner", conversation_id="thread", message="Which skills?")
    keys = SimpleNamespace(groq_api_key="fixture", groq_model="primary")
    events = []
    with (patch.object(copilot, "get_effective_keys", return_value=keys),
          patch.object(copilot, "reserve_prompt"),
          patch.object(copilot, "ChatGroq", return_value=SimpleNamespace(astream=empty)),
          pytest.raises(ValueError, match="empty reply")):
        asyncio.run(copilot.respond(turn, events.append))
    assert not any(e.get("status") == "done" for e in events)
