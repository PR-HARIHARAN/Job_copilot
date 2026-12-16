from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from app.graphs.copilot import Decision, next_step, propose, resolve_target


def test_target_resolution_requires_confident_owned_match():
    jobs = [{"id": "owned", "company": "Acme", "title": "Engineer"}]
    assert resolve_target(Decision(job_match_id="owned", target_confident=True), jobs) == "owned"
    assert resolve_target(Decision(job_match_id="owned", target_confident=False), jobs) is None
    assert resolve_target(Decision(job_match_id="other", target_confident=True), jobs) is None
    assert resolve_target(Decision(job_match_id="", target_confident=True), jobs) is None


def test_proposal_requires_selected_owned_job_and_never_applies_it():
    events = []
    state = {"user_id": "person", "conversation_id": "chat", "message": "mark applied", "job_match_id": "selected",
             "decision": {"intent": "set_status", "job_match_id": "other", "status": "applied"}}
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


def test_stream_copilot_persists_non_null_activity_for_both_turns():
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
            runner.invoke.return_value = Decision(intent="answer", job_match_id="", target_confident=False)
            return runner

        async def astream(self, _prompt):
            yield SimpleNamespace(content="Here is your match summary.")

    async def collect():
        return [e async for e in copilot.stream_copilot("user-1", "Summarize my top matches", None, "chat-1")]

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
    assert update_payload["title"] == "Summarize my top matches"
