from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from app.graphs.copilot import CopilotState, Decision, next_step, propose, resolve_target


def test_target_resolution_requires_confident_owned_match():
    jobs = [{"id": "owned", "company": "Acme", "title": "Engineer"}]
    assert resolve_target(Decision(job_match_id="owned", target_confident=True), jobs) == "owned"
    assert resolve_target(Decision(job_match_id="owned", target_confident=False), jobs) is None
    assert resolve_target(Decision(job_match_id="other", target_confident=True), jobs) is None
    assert resolve_target(Decision(job_match_id="", target_confident=True), jobs) is None


def test_proposal_requires_selected_owned_job_and_never_applies_it():
    events = []
    state = CopilotState(
        user_id="person", conversation_id="chat", message="mark applied", job_match_id="selected",
        decision=Decision(intent="set_status", job_match_id="other", status="applied"),
    )
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.eq.return_value.limit.return_value.execute.return_value.data = [
        {"id": "selected", "company": "Acme", "title": "Engineer", "status": "saved"}
    ]
    db.table.return_value.insert.return_value.execute.return_value.data = [{"id": "proposal-id"}]
    with patch("app.graphs.copilot.get_supabase", return_value=db):
        result = propose(state, events.append)
    assert next_step(state) == "propose"
    assert result["result"].startswith("Review")
    record = db.table.return_value.insert.call_args.args[0]
    assert record["job_match_id"] == "selected"
    assert record["payload"] == {"status": "applied"}
    assert record["conversation_id"] == "chat"
    assert next(event for event in events if event["type"] == "proposal")["proposal"]["id"] == "proposal-id"
    db.table.return_value.update.assert_not_called()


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

        def with_structured_output(self, _cls):
            runner = MagicMock()
            runner.invoke.return_value = Decision(intent=intent)
            return runner

        async def astream(self, _prompt):
            yield SimpleNamespace(content="Here is your match summary.")

    async def collect():
        return [e async for e in copilot.stream_copilot("user-1", message, None, "chat-1")]

    with patch.object(copilot, "get_supabase", return_value=db), patch.object(
        copilot, "get_effective_keys", return_value=keys
    ), patch.object(copilot, "ChatGroq", FakeModel):
        asyncio.run(collect())

    inserted_rows = tables["copilot_messages"].insert.call_args.args[0]
    assert len(inserted_rows) == 2
    assert set(inserted_rows[0].keys()) == set(inserted_rows[1].keys())
    assert inserted_rows[0]["activity"] == []
    assert inserted_rows[0]["proposal_id"] is None
    assert isinstance(inserted_rows[1]["activity"], list) and len(inserted_rows[1]["activity"]) > 0
    update_payload = tables["copilot_conversations"].update.call_args.args[0]
    assert update_payload["title"] == message
    if intent == "general_question":
        tables["user_profiles"].select.assert_not_called()
        tables["resumes"].select.assert_not_called()


def test_greeting_needs_no_workspace_or_model():
    from app.graphs import copilot

    with patch.object(copilot, "get_supabase") as db, patch.object(copilot, "get_effective_keys") as keys:
        events = list(copilot.copilot_graph.stream(
            {"user_id": "u", "conversation_id": "chat", "message": "Hi!"},
            stream_mode="custom",
        ))
    db.assert_not_called()
    keys.assert_not_called()
    assert {"type": "suggestions"} in events
    assert any("recent tasks" in event.get("token", "") for event in events)


def test_review_tasks_reads_owned_runs_without_router():
    from app.graphs import copilot

    with patch.object(copilot, "list_user_runs", return_value=[
        {"workflow_type": "tailor_resume", "status": "queued"},
    ]) as runs, patch.object(copilot, "ChatGroq") as model:
        result = copilot.copilot_graph.invoke(
            {"user_id": "u", "conversation_id": "chat", "message": "Review tasks"},
        )
    runs.assert_called_once_with("u", limit=5)
    model.assert_not_called()
    assert "Resume tailoring · queued" in result["result"]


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
