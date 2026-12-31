"""Exercise the real PostgREST query builder without contacting a Supabase project."""

import json
from collections import defaultdict
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from postgrest import SyncPostgrestClient


@pytest.fixture(autouse=True)
def isolated_model_budget(monkeypatch):
    """Each test owns its reservations, even when fixtures reuse a fake API key."""
    from app.services import llm_throttle
    monkeypatch.setattr(llm_throttle, "_TOKEN_WINDOW", {})


@pytest.fixture
def rest_db():
    rows = defaultdict(list)
    requests = []

    def matches(row, params):
        for key, value in params.multi_items():
            if key in {"select", "limit", "order"}:
                continue
            op, expected = value.split(".", 1)
            actual = row.get(key)
            if op == "eq":
                if actual != expected:
                    return False
            elif op == "gt":
                if actual <= expected:
                    return False
            elif op == "like" and expected.endswith("%"):
                if not actual.startswith(expected[:-1]):
                    return False
            else:
                pytest.fail(f"Unhandled filter {key}={value}")
        return True

    def handle(request):
        requests.append(request)
        table = rows[request.url.path.rsplit("/", 1)[-1]]
        if request.method == "POST":
            record = {"id": str(uuid4()), **json.loads(request.content)}
            if any(row["id"] == record["id"] for row in table):
                if "resolution=ignore-duplicates" in request.headers.get("prefer", ""):
                    return httpx.Response(201, json=[])
                pytest.fail("Unexpected duplicate insert")
            table.append(record)
            return httpx.Response(201, json=[record])

        params = request.url.params
        found = [row for row in table if matches(row, params)]
        if "order" in params:
            column, direction = params["order"].split(".")
            assert direction in {"asc", "desc"}
            found.sort(key=lambda row: row[column], reverse=direction == "desc")
        if request.method == "PATCH":
            for row in found:
                row.update(json.loads(request.content))
        elif request.method != "GET":
            pytest.fail(f"Unexpected method {request.method}")
        return httpx.Response(200, json=found[:int(params.get("limit", len(found)))])

    with httpx.Client(transport=httpx.MockTransport(handle)) as http:
        client = SyncPostgrestClient("https://db.example.test/rest/v1", http_client=http)
        yield SimpleNamespace(client=client, rows=rows, requests=requests)
