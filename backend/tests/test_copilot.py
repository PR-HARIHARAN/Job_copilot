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
