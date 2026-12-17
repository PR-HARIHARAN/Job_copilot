from unittest.mock import MagicMock, patch
from fastapi.testclient import TestClient
from app.main import _extract_text_from_bytes, _strip_latex_to_text, app
from app.graphs.daily_pipeline import _detect_ats
from app.services.emailer import build_digest_html, send_daily_digest_email
from app.services.rendercv_builder import (
    StructuredEducation,
    StructuredExperience,
    StructuredProject,
    StructuredResumeData,
    StructuredSkillRow,
    VALID_THEMES,
    compile_rendercv_pdf,
    parse_master_cv,
    serialize_master_cv,
)
from app.services.user_keys import UserRuntimeKeys, decrypt_secret, encrypt_secret, mask_secret
from app.services.vector_store import (
    delete_kb_vectors,
    list_kb_vectors,
    query_kb_vectors,
    upsert_kb_vector,
)

client = TestClient(app)


def test_health():
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json() == {"status": "ok"}


def test_cron_requires_secret():
    res = client.post("/api/cron/daily-digest")
    assert res.status_code == 401


def test_detect_ats():
    assert _detect_ats("https://boards.greenhouse.io/acme/jobs/123") == "greenhouse"
    assert _detect_ats("https://jobs.lever.co/acme/abc") == "lever"
    assert _detect_ats("https://jobs.ashbyhq.com/acme/xyz") == "ashby"
    assert _detect_ats("https://careers.acme.com/role") == "other"


def test_build_digest_html():
    html = build_digest_html(
        [
            {
                "id": "job-1",
                "title": "Senior AI Engineer",
                "company": "Acme AI",
                "match_score": 88,
                "compensation": "$180k - $220k",
                "summary": "Great fit for LangGraph and RAG experience.",
                "missing_keywords": ["Kubernetes", "Go"],
            }
        ],
        "https://app.example.com",
    )
    assert "Senior AI Engineer" in html
    assert "ACME AI" in html
    assert "88% MATCH" in html
    assert "PROACTIVE DIGEST" in html
    assert "OPEN COPILOT &amp; TAILOR" in html
    assert "https://app.example.com/jobs/job-1" in html


def test_user_key_encryption_and_masking():
    raw = "gsk_super_secret_key_12345"
    enc = encrypt_secret(raw)
    assert enc and enc != raw
    assert decrypt_secret(enc) == raw
    assert mask_secret(raw) == "gsk_••••2345"


def test_upstash_vector_rest_operations():
    mock_resp = MagicMock()
    mock_resp.raise_for_status.return_value = None
    mock_resp.json.return_value = {
        "result": {
            "nextCursor": "0",
            "vectors": [
                {
                    "id": "kb-1",
                    "metadata": {
                        "title": "RAG Agent",
                        "category": "project",
                        "content": "Built with LangGraph",
                        "created_at": "2026-01-01T00:00:00Z",
                    },
                }
            ],
        }
    }

    with patch("app.services.vector_store.httpx.post", return_value=mock_resp) as post_mock:
        upsert_kb_vector(
            "https://test-vector.upstash.io/",
            "tok_123",
            "user-1",
            "kb-1",
            [0.1] * 512,
            {"title": "RAG Agent", "category": "project", "content": "Built with LangGraph"},
        )
        assert post_mock.call_args.args[0] == "https://test-vector.upstash.io/upsert/user-1"

        listed = list_kb_vectors("https://test-vector.upstash.io", "tok_123", "user-1")
        assert len(listed) == 1
        assert listed[0]["title"] == "RAG Agent"

    query_resp = MagicMock()
    query_resp.raise_for_status.return_value = None
    query_resp.json.return_value = {
        "result": [
            {
                "id": "kb-1",
                "score": 0.92,
                "metadata": {"title": "RAG Agent", "category": "project", "content": "Built with LangGraph"},
            }
        ]
    }
    with patch("app.services.vector_store.httpx.post", return_value=query_resp):
        matches = query_kb_vectors("https://test-vector.upstash.io", "tok_123", "user-1", [0.1] * 512, top_k=3)
        assert matches[0]["similarity"] == 0.92

    del_resp = MagicMock()
    del_resp.raise_for_status.return_value = None
    with patch("app.services.vector_store.httpx.request", return_value=del_resp) as del_mock:
        delete_kb_vectors("https://test-vector.upstash.io", "tok_123", "user-1", ["kb-1"])
        assert del_mock.call_args.args[0] == "DELETE"
        assert del_mock.call_args.args[1] == "https://test-vector.upstash.io/delete/user-1"


def test_emailer_gmail_smtp_routing():
    smtp_instance = MagicMock()
    smtp_cm = MagicMock()
    smtp_cm.__enter__.return_value = smtp_instance
    keys = UserRuntimeKeys(
        email_provider="smtp",
        smtp_email="sender@gmail.com",
        smtp_app_password="abcd efgh ijkl mnop",
    )
    with patch("smtplib.SMTP", return_value=smtp_cm) as smtp_cls:
        status = send_daily_digest_email(
            to_email="user@example.com",
            jobs=[{"id": "1", "title": "AI Intern", "company": "Acme", "match_score": 90}],
            frontend_url="https://app.example.com",
            keys=keys,
        )
    assert status == "sent_smtp"
    smtp_cls.assert_called_once_with("smtp.gmail.com", 587, timeout=25)
    smtp_instance.starttls.assert_called_once()
    smtp_instance.login.assert_called_once_with("sender@gmail.com", "abcd efgh ijkl mnop")
    smtp_instance.send_message.assert_called_once()


def test_keys_route_requires_auth():
    res = client.get("/api/keys")
    assert res.status_code == 401


def test_upstash_project_only_filter():
    query_resp = MagicMock()
    query_resp.raise_for_status.return_value = None
    query_resp.json.return_value = {
        "result": [
            {
                "id": "kb-story",
                "score": 0.95,
                "metadata": {"title": "Prod Failure", "category": "failure", "content": "Rollback story"},
            },
            {
                "id": "kb-proj",
                "score": 0.89,
                "metadata": {"title": "Agentic Travel", "category": "project", "content": "LangGraph + FastAPI"},
            },
        ]
    }
    with patch("app.services.vector_store.httpx.post", return_value=query_resp):
        projects = query_kb_vectors(
            "https://test-vector.upstash.io",
            "tok_123",
            "user-1",
            [0.1] * 512,
            top_k=3,
            category_filter="project",
        )
    assert len(projects) == 1
    assert projects[0]["category"] == "project"
    assert projects[0]["title"] == "Agentic Travel"


def test_rendercv_faang_pdf_build():
    data = StructuredResumeData(
        name="Alex Candidate",
        headline="AI Engineer",
        email="alex@example.com",
        phone="+1 415 555 0100",
        github_username="alexdev",
        education=[
            StructuredEducation(
                institution="State University",
                area="Computer Science",
                degree="B.S.",
                date="2022 - 2026",
            ),
            StructuredEducation(
                institution="Ramya Senior Sec School",
                degree="HSC",
                area="",
                date="2020 - 2022",
            ),
        ],
        experience=[
            StructuredExperience(
                company="Acme AI",
                position="SWE Intern",
                date="May 2025 - Aug 2025",
                highlights=["Cut inference latency by 40% using FastAPI."],
            ),
            StructuredExperience(company="", position=""),
        ],
        projects=[
            StructuredProject(
                name="Job Copilot",
                github_url="https://github.com/alexdev/job-copilot",
                tech_stack="Python, LangGraph, RenderCV",
                date="2025",
                highlights=[
                    "Automated JD matching and FAANG A4 PDF tailoring using Upstash Vector RAG.",
                    "Reduced end-to-end tailor latency by 65% by locking Master Resume JSON.",
                ],
            ),
            StructuredProject(
                name="End-to-End MLOps Pipeline",
                github_url="https://github.com/alexdev/mlops",
                tech_stack="Docker, MLflow, AWS ECR, GitHub Actions",
                highlights=[
                    "Containerized training stages and tracked 50+ experiments in MLflow.",
                    "Automated ECR/EC2 deployments via CI/CD workflows.",
                ],
            ),
        ],
        achievements_and_opensource=[
            "Completed Intel Industrial Training on cloud engineering workflows.",
            "Rank 446 in Amazon ML Summer Challenge across 20k+ participants.",
            "Earned Machine Learning Specialization (Coursera, Andrew Ng).",
            "Open-source contribution: Fixed label slicing bug in Pandas (GitHub Issue #63311).",
        ],
        skills=[
            StructuredSkillRow(label="Languages", details="Python, TypeScript, SQL, JavaScript"),
            StructuredSkillRow(label="Backend & Systems", details="FastAPI, REST APIs, Docker, CI/CD"),
            StructuredSkillRow(label="AI & ML", details="LangGraph, LangChain, PyTorch, RAG, MLflow"),
        ],
    )
    for th in VALID_THEMES:
        pdf_bytes, typst_src, pages = compile_rendercv_pdf(data, theme=th, auto_fit_one_page=True)
        assert pdf_bytes.startswith(b"%PDF")
        assert pages == 1, f"{th} overflowed to {pages} pages"

    _, typst_src, _ = compile_rendercv_pdf(data, theme="classic", auto_fit_one_page=True)
    assert "== Achievements & Certifications" in typst_src
    ach_section = typst_src.split("== Achievements & Certifications", 1)[1]
    assert ach_section.index("Open-source contribution") < ach_section.index("Intel Industrial Training")
    assert "Alex Candidate" in typst_src
    assert "https://github.com/alexdev/job-copilot" in typst_src
    assert "Tech Stack: Python, LangGraph, RenderCV" in typst_src

    serialized = serialize_master_cv(data, theme="classic")
    parsed = parse_master_cv(serialized)
    assert parsed is not None
    parsed_data, parsed_theme = parsed
    assert parsed_theme == "classic"
    assert parsed_data.projects[0].github_url == "https://github.com/alexdev/job-copilot"

    from app.graphs.resume_tailor import TailoredDeltaOutput, _invoke_json
    from langchain_core.messages import HumanMessage, SystemMessage

    delta = TailoredDeltaOutput.model_validate(
        {
            "headline": None,
            "projects": [
                {
                    "name": "Proj",
                    "github_url": None,
                    "live_url": None,
                    "tech_stack": ["Python", "LangChain", "LangGraph", "LLMs"],
                    "date": None,
                    "summary": None,
                    "highlights": "Built RAG chatbot cutting latency by 40%.",
                }
            ],
            "skills": [{"label": "Languages", "details": ["Python", "SQL"]}],
        }
    )
    assert delta.headline == ""
    assert delta.projects[0].github_url == ""
    assert delta.projects[0].live_url == ""
    assert delta.projects[0].tech_stack == "Python, LangChain, LangGraph, LLMs"
    assert delta.projects[0].highlights == ["Built RAG chatbot cutting latency by 40%."]
    assert delta.skills[0].details == "Python, SQL"

    # Verify agent self-repair loop recovers from invalid JSON on attempt 1
    bad_resp = MagicMock()
    bad_resp.content = '{"headline": "AI Intern", "projects": "broken_not_a_list", "skills": []}'
    good_resp = MagicMock()
    good_resp.content = '{"headline": "AI Intern", "projects": [{"name": "Fix", "tech_stack": "Python"}], "skills": [{"label": "Lang", "details": "Python"}]}'
    bound_llm = MagicMock()
    bound_llm.invoke.side_effect = [bad_resp, good_resp]
    fake_llm = MagicMock()
    fake_llm.bind.return_value = bound_llm
    repaired = _invoke_json(
        fake_llm,
        TailoredDeltaOutput,
        [SystemMessage(content="sys"), HumanMessage(content="usr")],
    )
    assert repaired.projects[0].name == "Fix"
    assert bound_llm.invoke.call_count == 2


def test_extract_text_from_tex_and_txt():
    tex = b"\\section{Experience}\nBuilt FastAPI & LangGraph pipelines."
    out = _extract_text_from_bytes("resume.tex", tex)
    assert "FastAPI & LangGraph" in out


def test_strip_latex_to_text():
    raw = r"\section{Projects}\textbf{Job Copilot} \item Built with \href{https://x.com}{FastAPI}"
    plain = _strip_latex_to_text(raw)
    assert "Projects" in plain
    assert "Job Copilot" in plain
    assert "FastAPI" in plain
    assert "\\textbf" not in plain


def test_fetch_available_groq_models_filters_and_recommends():
    from app.services.user_keys import fetch_available_groq_models

    mock_resp = MagicMock()
    mock_resp.status_code = 200
    mock_resp.json.return_value = {
        "data": [
            {"id": "whisper-large-v3", "active": True, "owned_by": "OpenAI", "context_window": 0},
            {"id": "openai/gpt-oss-120b", "active": True, "owned_by": "OpenAI", "context_window": 131072},
            {"id": "openai/gpt-oss-20b", "active": True, "owned_by": "OpenAI", "context_window": 131072},
            {"id": "qwen/qwen3-32b", "active": True, "owned_by": "Alibaba", "context_window": 131072},
            {"id": "deprecated-model", "active": False, "owned_by": "Other", "context_window": 8192},
        ]
    }
    fake_client = MagicMock()
    fake_client.get.return_value = mock_resp
    cm = MagicMock()
    cm.__enter__.return_value = fake_client
    cm.__exit__.return_value = False

    with patch("app.services.user_keys.httpx.Client", return_value=cm):
        out = fetch_available_groq_models("gsk_test123")

    ids = [m["id"] for m in out["models"]]
    assert "whisper-large-v3" not in ids
    assert "deprecated-model" not in ids
    assert "openai/gpt-oss-20b" in ids
    assert "openai/gpt-oss-120b" in ids
    assert out["recommended_model"] == "openai/gpt-oss-20b"


def test_groq_models_route_requires_auth():
    res = client.post("/api/keys/groq-models", json={"groq_api_key": "gsk_test"})
    assert res.status_code == 401


def test_key_test_route_requires_auth():
    res = client.post("/api/keys/test", json={"provider": "tavily", "tavily_api_key": "tvly-x"})
    assert res.status_code == 401


def test_test_provider_key_verifies_upstash_dims_and_resend_domains():
    from app.services.user_keys import test_provider_key

    # Upstash wrong dimension (1536 instead of 512)
    upstash_bad = MagicMock()
    upstash_bad.status_code = 200
    upstash_bad.json.return_value = {"result": {"dimension": 1536, "similarityFunction": "COSINE", "vectorCount": 0}}
    cm = MagicMock()
    cm.__enter__.return_value.get.return_value = upstash_bad
    cm.__exit__.return_value = False

    with patch("app.services.user_keys._fetch_raw_row", return_value={}), patch(
        "app.services.user_keys.httpx.Client", return_value=cm
    ):
        res_bad = test_provider_key(
            "u1",
            "upstash",
            {"upstash_vector_rest_url": "https://x.upstash.io", "upstash_vector_rest_token": "tok"},
        )
    assert res_bad["ok"] is False
    assert "512" in res_bad["message"]

    # Resend domain verified check
    resend_ok = MagicMock()
    resend_ok.status_code = 200
    resend_ok.json.return_value = {"data": [{"name": "hariharan.dev", "status": "verified"}]}
    cm2 = MagicMock()
    cm2.__enter__.return_value.get.return_value = resend_ok
    cm2.__exit__.return_value = False

    with patch("app.services.user_keys._fetch_raw_row", return_value={}), patch(
        "app.services.user_keys.httpx.Client", return_value=cm2
    ):
        res_ok = test_provider_key(
            "u1",
            "resend",
            {"resend_api_key": "re_test", "from_email": "Job Copilot <alerts@hariharan.dev>"},
        )
    assert res_ok["ok"] is True
    assert "hariharan.dev" in res_ok["message"]


def test_get_effective_keys_does_not_fallback_to_env():
    from app.services.user_keys import get_effective_keys

    fake_settings = MagicMock(
        GROQ_API_KEY="env_groq",
        TAVILY_API_KEY="env_tavily",
        VOYAGE_API_KEY="env_voyage",
        APIFY_API_TOKEN="env_apify",
        UPSTASH_VECTOR_REST_URL="https://env.upstash.io",
        UPSTASH_VECTOR_REST_TOKEN="env_upstash",
        RESEND_API_KEY="env_resend",
    )
    with patch("app.services.user_keys._fetch_raw_row", return_value={}), patch(
        "app.services.user_keys.get_settings", return_value=fake_settings, create=True
    ):
        keys = get_effective_keys("user-without-keys")

    assert keys.groq_api_key == ""
    assert keys.tavily_api_key == ""
    assert keys.voyage_api_key == ""
    assert keys.apify_api_token == ""
    assert keys.upstash_vector_rest_url == ""
    assert keys.upstash_vector_rest_token == ""
    assert keys.resend_api_key == ""
    assert keys.using_user_keys is False


def test_object_storage_s3_upload_and_inline_signed_url():
    from app.services.object_storage import (
        create_resume_signed_url,
        derive_s3_region,
        normalize_s3_endpoint,
        test_s3_connection,
        upload_resume_object,
    )

    assert (
        normalize_s3_endpoint("s3.us-west-004.backblazeb2.com/")
        == "https://s3.us-west-004.backblazeb2.com"
    )
    assert derive_s3_region("https://s3.us-west-004.backblazeb2.com", "") == "us-west-004"
    assert derive_s3_region("https://fly.storage.tigris.dev", "auto") == "auto"

    mock_client = MagicMock()
    mock_client.generate_presigned_url.return_value = "https://b2.example/presigned.pdf"
    s3_keys = UserRuntimeKeys(
        s3_endpoint_url="https://s3.us-west-004.backblazeb2.com",
        s3_bucket="my-resumes",
        s3_region="us-west-004",
        s3_access_key_id="005abc",
        s3_secret_access_key="K005secret",
    )

    with patch("app.services.object_storage.boto3.client", return_value=mock_client) as mock_boto, patch(
        "app.services.object_storage.get_effective_keys", return_value=s3_keys
    ):
        res = test_s3_connection(
            "https://s3.us-west-004.backblazeb2.com",
            "my-resumes",
            "",
            "005abc0000000000000000001",
            "K005secret",
        )
        assert res["ok"] is True
        assert "my-resumes" in res["message"]
        mock_client.head_bucket.assert_not_called()
        mock_client.put_object.assert_called()
        mock_client.get_object.assert_called_once()
        mock_client.delete_object.assert_called_once()
        cfg = mock_boto.call_args.kwargs["config"]
        assert cfg.request_checksum_calculation == "when_required"
        assert cfg.response_checksum_validation == "when_required"

        stored_path = upload_resume_object(
            "user-1",
            "user-1/tailored.pdf",
            b"%PDF-1.4 mock",
            "application/pdf",
        )
        assert stored_path == "s3:user-1/tailored.pdf"

        signed = create_resume_signed_url(
            "user-1",
            stored_path,
            expires_in=600,
        )
        assert signed == "https://b2.example/presigned.pdf"
        _, call_kwargs = mock_client.generate_presigned_url.call_args
        assert call_kwargs["Params"]["ResponseContentDisposition"] == "inline"
        assert call_kwargs["Params"]["ResponseContentType"] == "application/pdf"

    from botocore.exceptions import ClientError

    master_fail_client = MagicMock()
    master_fail_client.put_object.side_effect = ClientError(
        {"Error": {"Code": "403", "Message": "Forbidden"}, "ResponseMetadata": {"HTTPStatusCode": 403}},
        "PutObject",
    )
    with patch("app.services.object_storage.boto3.client", return_value=master_fail_client):
        master_res = test_s3_connection(
            "s3.us-east-005.backblazeb2.com",
            "Resume20",
            "",
            "fd9a54e702b5",
            "0057367040cf4d9_mock_master_key",
        )
        assert master_res["ok"] is False
        assert "Master Application Keys" in master_res["message"]


def test_resend_sending_access_key_verification():
    from app.services.user_keys import test_provider_key

    restricted_domains_resp = MagicMock(
        status_code=401,
        text='{"name":"restricted_api_key","message":"This API key is restricted to only send emails"}',
    )
    restricted_domains_resp.json.return_value = {
        "name": "restricted_api_key",
        "message": "This API key is restricted to only send emails",
    }
    own_email_403_resp = MagicMock(
        status_code=403,
        text='{"name":"validation_error","message":"You can only send testing emails to your own email address."}',
    )
    own_email_403_resp.json.return_value = {
        "name": "validation_error",
        "message": "You can only send testing emails to your own email address.",
    }

    mock_http = MagicMock()
    mock_http.__enter__.return_value = mock_http
    mock_http.get.return_value = restricted_domains_resp
    mock_http.post.return_value = own_email_403_resp

    with patch("app.services.user_keys._fetch_raw_row", return_value={}), patch(
        "app.services.user_keys.httpx.Client", return_value=mock_http
    ), patch("app.services.user_keys.httpx.get", return_value=restricted_domains_resp), patch(
        "app.services.user_keys.httpx.post", return_value=own_email_403_resp
    ):
        result = test_provider_key(
            "user-1",
            "resend",
            {
                "resend_api_key": "re_test_valid_sending_key",
                "from_email": "Job Copilot <onboarding@resend.dev>",
                "test_to_email": "owner@example.com",
            },
        )
    assert result["ok"] is True

    invalid_resp = MagicMock(
        status_code=401,
        text='{"name":"validation_error","message":"API key is invalid"}',
    )
    invalid_resp.json.return_value = {
        "name": "validation_error",
        "message": "API key is invalid",
    }
    mock_http_bad = MagicMock()
    mock_http_bad.__enter__.return_value = mock_http_bad
    mock_http_bad.get.return_value = invalid_resp
    mock_http_bad.post.return_value = invalid_resp

    with patch("app.services.user_keys._fetch_raw_row", return_value={}), patch(
        "app.services.user_keys.httpx.Client", return_value=mock_http_bad
    ), patch("app.services.user_keys.httpx.get", return_value=invalid_resp), patch(
        "app.services.user_keys.httpx.post", return_value=invalid_resp
    ):
        bad_result = test_provider_key(
            "user-1",
            "resend",
            {
                "resend_api_key": "re_invalid_key",
                "from_email": "Job Copilot <onboarding@resend.dev>",
                "test_to_email": "owner@example.com",
            },
        )
    assert bad_result["ok"] is False


def test_upstash_422_raises_actionable_message_and_rejects_hybrid_index():
    import httpx
    import pytest

    req = httpx.Request("POST", "https://vec.upstash.io/upsert/u1")
    err_resp = httpx.Response(
        422,
        request=req,
        json={"error": "Invalid vector dimension: 512, expected: 1536", "status": 422},
    )
    with patch("app.services.vector_store.httpx.post", return_value=err_resp):
        with pytest.raises(httpx.HTTPStatusError) as exc_info:
            upsert_kb_vector(
                "https://vec.upstash.io",
                "tok",
                "u1",
                "id-1",
                [0.1] * 512,
                {"title": "Story", "category": "story", "content": "Details"},
            )
    assert "Invalid vector dimension: 512, expected: 1536" in str(exc_info.value)
    assert "512 dimensions" in str(exc_info.value)

    from app.services.user_keys import test_provider_key

    hybrid_resp = MagicMock(status_code=200)
    hybrid_resp.json.return_value = {
        "result": {
            "dimension": 512,
            "indexType": "HYBRID",
            "sparseIndex": {"embeddingModel": "BM25"},
            "similarityFunction": "COSINE",
        }
    }
    mock_http = MagicMock()
    mock_http.__enter__.return_value = mock_http
    mock_http.get.return_value = hybrid_resp
    with patch("app.services.user_keys._fetch_raw_row", return_value={}), patch(
        "app.services.user_keys.httpx.Client", return_value=mock_http
    ):
        hybrid_check = test_provider_key(
            "u1",
            "upstash",
            {"upstash_vector_rest_url": "https://vec.upstash.io", "upstash_vector_rest_token": "tok"},
        )
    assert hybrid_check["ok"] is False
    assert "Hybrid/Sparse" in hybrid_check["message"]


def test_auth_retries_transient_eagain_and_coalesces():
    import asyncio
    import errno
    import httpx
    from app import db

    db._token_cache.clear()
    db._token_locks.clear()

    calls = 0

    async def fake_get(_url, **_kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise OSError(errno.EAGAIN, "Resource temporarily unavailable")
        return httpx.Response(
            200,
            request=httpx.Request("GET", "https://example.supabase.co/auth/v1/user"),
            json={"id": "user-123"},
        )

    fake_client = MagicMock()
    fake_client.get = fake_get
    fake_settings = MagicMock(SUPABASE_URL="https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY="srv")

    async def run():
        with patch.object(db, "get_settings", return_value=fake_settings), patch.object(
            db, "_get_auth_async_client", return_value=fake_client
        ):
            r1, r2 = await asyncio.gather(
                db.get_current_user_id("Bearer test-jwt-eagain"),
                db.get_current_user_id("Bearer test-jwt-eagain"),
            )
            return r1, r2

    u1, u2 = asyncio.run(run())
    assert u1 == "user-123"
    assert u2 == "user-123"
    # First request retried once (2 attempts); concurrent caller reused cached result (0 extra HTTP calls)
    assert calls == 2
