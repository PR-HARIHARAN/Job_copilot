from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from app.main import JobUpdate, update_job


class JobTable:
    """Apply filters and the update together, as in a PostgREST PATCH."""

    def __init__(self, row):
        self.row = row
        self.filters = {}

    def update(self, values):
        self.values = values
        return self

    def eq(self, column, value):
        self.filters[column] = value
        return self

    def execute(self):
        if not self.filters.items() <= self.row.items():
            return SimpleNamespace(data=[])
        self.row.update(self.values)
        return SimpleNamespace(data=[self.row])


@pytest.mark.parametrize("status, expected", [("applied", "new"), ("interview", "saved")])
def test_old_bookmark_cannot_reverse_application_progress(status, expected):
    row = {"id": "job", "user_id": "me", "status": status}
    with patch("app.main.get_supabase") as db:
        db.return_value.table.return_value = JobTable(row)
        change = JobUpdate(expected_status=expected, status="saved" if expected == "new" else "new")
        with pytest.raises(HTTPException) as error:
            update_job("job", change, "me")
    assert error.value.status_code == 409
    assert row["status"] == status


def test_conditional_job_changes_still_require_owner_and_record_application_time():
    row = {"id": "job", "user_id": "me", "status": "saved"}
    with patch("app.main.get_supabase") as db:
        change = JobUpdate(expected_status="saved", status="applied")
        for job, user in (("job", "someone-else"), ("different", "me")):
            db.return_value.table.return_value = JobTable(row)
            with pytest.raises(HTTPException):
                update_job(job, change, user)
            assert row["status"] == "saved"
        db.return_value.table.return_value = JobTable(row)
        result = update_job("job", change, "me")
        assert result["job"]["status"] == "applied"
        assert result["job"]["applied_at"]
        db.return_value.table.return_value = JobTable(row)
        assert update_job("job", JobUpdate(notes="Interview Friday"), "me")["job"]["notes"] == "Interview Friday"


def test_tracker_stage_changes_do_not_write_the_guard_or_overwrite_an_intervening_change():
    row = {"id": "job", "user_id": "me", "status": "applied", "notes": "Follow up on Friday"}
    with patch("app.main.get_supabase") as db:
        db.return_value.table.side_effect = lambda _: JobTable(row)
        update_job("job", JobUpdate(expected_status="applied", status="shortlisted"), "me")
        with pytest.raises(HTTPException) as conflict:
            update_job("job", JobUpdate(expected_status="applied", status="closed", notes="Old notes"), "me")
        assert conflict.value.status_code == 409
        assert row == {"id": "job", "user_id": "me", "status": "shortlisted", "notes": "Follow up on Friday"}
        update_job("job", JobUpdate(expected_status="shortlisted", status="rejected"), "me")
        assert row["status"] == "rejected"
