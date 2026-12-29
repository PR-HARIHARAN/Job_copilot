from unittest.mock import Mock, patch

import pytest

from scripts import daily_digest


@pytest.fixture
def runner(monkeypatch):
    monkeypatch.setenv("BACKEND_URL", "https://backend.example/")
    monkeypatch.setenv("CRON_SECRET", "test-secret")
    with patch.object(daily_digest, "time") as clock, patch.object(
        daily_digest.http.client, "HTTPSConnection"
    ) as https:
        clock.monotonic.return_value = 0

        def advance(seconds):
            clock.monotonic.return_value += seconds

        clock.sleep.side_effect = advance
        yield https.return_value, clock


def response(status, body=b""):
    result = Mock(status=status)
    result.read.return_value = body
    return result


def test_render_wakes_after_four_502s_and_loading_page(runner):
    conn, clock = runner
    conn.getresponse.side_effect = [
        *[response(502) for _ in range(4)],
        response(200, b"<html>Starting</html>"),
        response(200, b'{"status":"ok"}'),
    ]
    daily_digest.run("health")
    assert clock.monotonic() > 30
    assert conn.request.call_count == 6
    for call in conn.request.call_args_list:
        assert call.args == ("GET", "/health")
        assert "Authorization" not in call.kwargs["headers"]


def test_persistent_gateway_failure_stops_within_budget(runner):
    conn, clock = runner
    conn.getresponse.return_value = response(502)
    with pytest.raises(SystemExit, match="health failed"):
        daily_digest.run("health")
    assert 570 <= clock.monotonic() <= 600


@pytest.mark.parametrize("status", [302, 401, 403, 404])
def test_redirect_or_configuration_error_stops_immediately(runner, status):
    conn, clock = runner
    conn.getresponse.return_value = response(status)
    with pytest.raises(SystemExit, match=str(status)):
        daily_digest.run("trigger")
    clock.sleep.assert_not_called()
    conn.request.assert_called_once()


def test_retry_recovers_from_timeout_and_partial_enqueue(runner, capsys):
    conn, _ = runner
    conn.getresponse.side_effect = [
        TimeoutError(),
        response(202, b'{"status":"accepted","queued":1,"already_queued":0,"errors":[{"user_id":"private"}]}'),
        response(202, b'{"status":"accepted","queued":1,"already_queued":1,"errors":[]}'),
    ]
    daily_digest.run("trigger")
    assert conn.request.call_count == 3
    assert conn.request.call_args.args == ("POST", "/api/cron/daily-digest")
    assert conn.request.call_args.kwargs["headers"]["Authorization"] == "Bearer test-secret"
    log = capsys.readouterr().out
    assert "Queued 1, reused 1, failed 0" in log
    assert "private" not in log and "test-secret" not in log


def test_persistent_partial_enqueue_fails_the_job(runner):
    conn, _ = runner
    conn.getresponse.return_value = response(
        202, b'{"status":"accepted","queued":0,"already_queued":1,"errors":[{}]}'
    )
    with pytest.raises(SystemExit, match="trigger failed after 3 attempts"):
        daily_digest.run("trigger")
