from unittest.mock import MagicMock, patch
import pytest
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


def test_graph_readiness_is_offline_and_reports_deployed_revision(monkeypatch):
    from app.graphs import copilot, daily_pipeline, health

    monkeypatch.setenv("RENDER_GIT_COMMIT", "1234567890abcdef")
    health.check_graphs.cache_clear()
    with (patch.object(copilot, "get_supabase") as conversations,
          patch.object(copilot, "get_effective_keys") as router,
          patch.object(daily_pipeline, "get_supabase") as storage,
          patch.object(daily_pipeline, "send_daily_digest_email") as email,
          patch.object(daily_pipeline, "TavilyClient") as search):
        res = client.get("/health/graphs")
        assert res.status_code == 200
        assert res.json() == {"status": "ok", "revision": "1234567890ab"}
        assert res.headers["cache-control"] == "no-store"
        for service in (conversations, router, storage, email, search):
            service.assert_not_called()
    with patch.object(health, "check_graphs", side_effect=RuntimeError("internal details")):
        failed = client.get("/health/graphs")
        assert failed.status_code == 503 and "internal details" not in failed.text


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
    assert "1 High-Priority Role Found Today" in html
    assert "OPEN COPILOT &amp; TAILOR" in html
    assert "background-color:#151519" in html
    assert "https://app.example.com/jobs/job-1" in html

    preview = build_digest_html(
        [{"id": "job-2", "company": "<Acme>", "url": "javascript:alert(1)"}],
        "https://app.example.com",
        preview=True,
    )
    assert "Digest preview" in preview
    assert "&lt;ACME&gt;" in preview
    assert "javascript:" not in preview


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

    mock_dns = [(2, 1, 6, "", ("93.184.216.34", 0))]
    with patch("app.services.url_guard.socket.getaddrinfo", return_value=mock_dns), patch(
        "app.services.vector_store.httpx.post", return_value=mock_resp
    ) as post_mock:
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
    with patch("app.services.url_guard.socket.getaddrinfo", return_value=mock_dns), patch(
        "app.services.vector_store.httpx.post", return_value=query_resp
    ):
        matches = query_kb_vectors("https://test-vector.upstash.io", "tok_123", "user-1", [0.1] * 512, top_k=3)
        assert matches[0]["similarity"] == 0.92

    del_resp = MagicMock()
    del_resp.raise_for_status.return_value = None
    with patch("app.services.url_guard.socket.getaddrinfo", return_value=mock_dns), patch(
        "app.services.vector_store.httpx.request", return_value=del_resp
    ) as del_mock:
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
    mock_dns = [(2, 1, 6, "", ("93.184.216.34", 0))]
    with patch("app.services.url_guard.socket.getaddrinfo", return_value=mock_dns), patch(
        "app.services.vector_store.httpx.post", return_value=query_resp
    ):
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


def test_github_rejected_token_has_reconnect_message():
    import httpx
    import pytest
    from unittest.mock import patch
    from app.graphs.github_kb_agent import GitHubCredentialsError, list_github_repos

    with patch("app.graphs.github_kb_agent.httpx.Client") as client:
        get = client.return_value.__enter__.return_value.get
        get.return_value = httpx.Response(401, json={"message": "Bad credentials"})
        with pytest.raises(GitHubCredentialsError, match="Reconnect GitHub"):
            list_github_repos(token="expired-token")
        get.assert_called_once()


def test_github_distinguishes_throttling_from_permission_errors():
    import httpx
    import pytest
    from app.graphs.github_kb_agent import GitHubCredentialsError, GitHubRateLimitError, list_github_repos

    with patch("app.graphs.github_kb_agent.httpx.Client") as client:
        get = client.return_value.__enter__.return_value.get
        account = httpx.Response(200, json={"login": "octocat"})
        get.side_effect = [account, httpx.Response(403, headers={"X-RateLimit-Remaining": "0"})]
        with pytest.raises(GitHubRateLimitError, match="temporarily"):
            list_github_repos(token="test-token")
        get.side_effect = [account, httpx.Response(403, json={"message": "Resource not accessible"})]
        with pytest.raises(GitHubCredentialsError, match="Reconnect GitHub"):
            list_github_repos(token="test-token")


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


def test_resume_extraction_reads_native_text_across_pages():
    import io
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    writer = PdfWriter()
    for text in ("Education", "Projects and Technical Skills"):
        page = writer.add_blank_page(width=595, height=842)
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({
                NameObject("/F1"): DictionaryObject({
                    NameObject("/Type"): NameObject("/Font"),
                    NameObject("/Subtype"): NameObject("/Type1"),
                    NameObject("/BaseFont"): NameObject("/Helvetica"),
                }),
            }),
        })
        stream = DecodedStreamObject()
        stream.set_data(f"BT /F1 12 Tf 20 800 Td ({text}) Tj ET".encode())
        page[NameObject("/Contents")] = writer._add_object(stream)
    writer.add_blank_page(width=595, height=842)
    pdf = io.BytesIO()
    writer.write(pdf)
    assert _extract_text_from_bytes("resume.pdf", pdf.getvalue()) == "Education\n\nProjects and Technical Skills"


def test_unreadable_resume_upload_does_not_use_saved_resume():
    from app.db import get_current_user_id

    app.dependency_overrides[get_current_user_id] = lambda: "resume-test-user"
    try:
        with (
            patch("app.main._extract_text_from_bytes", return_value=""),
            patch("app.main.load_master_resume_record") as load_saved,
            patch("app.main.parse_resume_to_master_data") as parse,
        ):
            response = client.post("/api/resumes/prefill-master", files={"pdf_file": ("scan.pdf", b"scan", "application/pdf")})
            assert response.status_code == 422
            load_saved.assert_not_called()
            parse.assert_not_called()
    finally:
        app.dependency_overrides.pop(get_current_user_id, None)


def test_resume_parser_retries_when_a_source_section_is_missing():
    from app.graphs.resume_tailor import parse_resume_to_master_data
    from app.services.rendercv_builder import StructuredProject

    incomplete = StructuredResumeData(name="Example Candidate")
    complete = StructuredResumeData(name="Example Candidate", projects=[StructuredProject(name="Example Project")])
    with (
        patch("app.graphs.resume_tailor.get_effective_keys", return_value=UserRuntimeKeys(groq_api_key="test")),
        patch("app.graphs.resume_tailor.retrieve_kb_projects_tool") as kb,
        patch("app.graphs.resume_tailor.ChatGroq"),
        patch("app.graphs.resume_tailor._invoke_json", side_effect=[incomplete, complete]) as parse,
    ):
        kb.invoke.return_value = []
        result = parse_resume_to_master_data("resume-test-user", "Example Candidate\nProjects\nExample Project")
    assert result.projects[0].name == "Example Project"
    assert parse.call_count == 2


@pytest.mark.parametrize("suffix", ["tex", "txt", "md"])
def test_extract_text_from_tex_and_txt(suffix):
    text = "Résumés • FastAPI & LangGraph\nBengaluru ₹25,000"
    if suffix == "tex":
        text = "\\section{Experience}\n" + text
    assert _extract_text_from_bytes(f"resume.{suffix}", text.encode()) == text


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


def test_onboarding_stores_only_changed_keys_and_tests_the_saved_value():
    from app.db import get_current_user_id
    from app.services.user_keys import VALID_KEY_FIELDS

    raw_key = "tvly-onboarding-test-value"
    stored = {"github_token_enc": "existing-github-ciphertext"}
    table = MagicMock()
    table.upsert.side_effect = lambda values, **kwargs: stored.update(values) or table
    response = MagicMock(status_code=200)
    response.json.return_value = {"key": {"usage": 0}}
    provider = MagicMock()
    provider.__enter__.return_value.get.return_value = response

    app.dependency_overrides[get_current_user_id] = lambda: "onboarding-user"
    try:
        with (
            patch("app.services.user_keys.get_supabase") as db,
            patch("app.services.user_keys._fetch_raw_row", return_value=stored),
            patch("app.services.user_keys.httpx.Client", return_value=provider),
        ):
            db.return_value.table.return_value = table
            credentials = {
                field: raw_key if field == "tavily_api_key" else f"fake-onboarding-{field}"
                for field in VALID_KEY_FIELDS
            }
            saved = client.put("/api/keys", json=credentials)
            assert saved.status_code == 200
            assert saved.json()["keys"]["tavily_api_key"]["configured"] is True
            for field, value in credentials.items():
                assert value not in saved.text
                assert stored[f"{field}_enc"] != value
                assert decrypt_secret(stored[f"{field}_enc"]) == value
            assert stored["github_token_enc"] == "existing-github-ciphertext"

            changed = client.put("/api/keys", json={"groq_model": "model-b"})
            assert changed.status_code == 200
            assert set(table.upsert.call_args.args[0]) == {"user_id", "groq_model", "updated_at"}
            assert table.upsert.call_args.args[0]["user_id"] == "onboarding-user"

            tested = client.post("/api/keys/test", json={"provider": "tavily"})
            assert tested.status_code == 200 and tested.json()["ok"] is True
            assert provider.__enter__.return_value.get.call_args.kwargs["headers"]["Authorization"] == f"Bearer {raw_key}"
            assert raw_key not in tested.text

            oversized = "private-test-value-" * 40
            invalid = client.post("/api/keys/test", json={"provider": "tavily", "tavily_api_key": oversized})
            assert invalid.status_code == 422
            assert "private-test-value" not in invalid.text
    finally:
        app.dependency_overrides.pop(get_current_user_id, None)


def test_test_provider_key_verifies_upstash_dims_and_resend_domains():
    from app.services.user_keys import test_provider_key

    # Upstash wrong dimension (1536 instead of 512)
    upstash_bad = MagicMock()
    upstash_bad.status_code = 200
    upstash_bad.json.return_value = {"result": {"dimension": 1536, "similarityFunction": "COSINE", "vectorCount": 0}}
    cm = MagicMock()
    cm.__enter__.return_value.get.return_value = upstash_bad
    cm.__exit__.return_value = False

    mock_dns = [(2, 1, 6, "", ("93.184.216.34", 0))]
    with patch("app.services.url_guard.socket.getaddrinfo", return_value=mock_dns), patch(
        "app.services.user_keys._fetch_raw_row", return_value={}
    ), patch("app.services.user_keys.httpx.Client", return_value=cm):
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

    mock_dns = [(2, 1, 6, "", ("93.184.216.34", 0))]
    with patch("app.services.url_guard.socket.getaddrinfo", return_value=mock_dns):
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

    with patch("app.services.url_guard.socket.getaddrinfo", return_value=mock_dns), patch(
        "app.services.object_storage.boto3.client", return_value=mock_client
    ) as mock_boto, patch("app.services.object_storage.get_effective_keys", return_value=s3_keys):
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
    with patch("app.services.url_guard.socket.getaddrinfo", return_value=mock_dns), patch(
        "app.services.object_storage.boto3.client", return_value=master_fail_client
    ):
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
                "test_to_email": "owner@example.com",
            },
        )
    assert mock_http.post.call_args.kwargs["json"]["from"] == "JobCopilot <onboarding@resend.dev>"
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
    mock_dns = [(2, 1, 6, "", ("93.184.216.34", 0))]
    with patch("app.services.url_guard.socket.getaddrinfo", return_value=mock_dns), patch(
        "app.services.vector_store.httpx.post", return_value=err_resp
    ):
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
    with patch("app.services.url_guard.socket.getaddrinfo", return_value=mock_dns), patch(
        "app.services.user_keys._fetch_raw_row", return_value={}
    ), patch("app.services.user_keys.httpx.Client", return_value=mock_http):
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


# --- Checkpoint 1 Security Hardening Regression Tests ---
def test_url_guard_blocks_ssrf_and_unsafe_redirects():
    import httpx
    import pytest
    from app.services.url_guard import (
        normalize_and_validate_s3_endpoint,
        safe_http_get,
        validate_public_web_url,
        validate_upstash_url,
    )

    for bad in [
        "http://127.0.0.1:8000/admin",
        "http://169.254.169.254/latest/meta-data/",
        "https://localhost/secret",
        "https://[::1]/secret",
        "http://10.0.0.5/internal",
        "https://user:pass@jobs.lever.co/acme",
        "ftp://jobs.lever.co/acme",
    ]:
        with pytest.raises(ValueError):
            validate_public_web_url(bad)

    for bad_upstash in [
        "http://test.upstash.io",
        "https://evil.com",
        "https://user:pass@test.upstash.io",
        "https://169.254.169.254",
    ]:
        with pytest.raises(ValueError):
            validate_upstash_url(bad_upstash)

    for bad_s3 in [
        "http://s3.us-west-004.backblazeb2.com",
        "https://169.254.169.254",
        "https://evil-internal.local",
    ]:
        with pytest.raises(ValueError):
            normalize_and_validate_s3_endpoint(bad_s3)

    # DNS rebinding check: public domain resolving to loopback/metadata must be blocked
    loopback_dns = [(2, 1, 6, "", ("127.0.0.1", 0))]
    with patch("app.services.url_guard.socket.getaddrinfo", return_value=loopback_dns):
        with pytest.raises(ValueError, match="private, loopback, or reserved"):
            validate_public_web_url("https://rebind.example.com/job")
        with pytest.raises(ValueError, match="private, loopback, or reserved"):
            validate_upstash_url("https://good-slug.upstash.io")

    # Redirect hopping to internal address must be rejected before second hop executes
    public_dns = [(2, 1, 6, "", ("93.184.216.34", 0))]
    redir_resp = httpx.Response(
        302,
        request=httpx.Request("GET", "https://boards.greenhouse.io/acme/jobs/1"),
        headers={"Location": "http://127.0.0.1:8000/internal"},
    )
    mock_client = MagicMock()
    mock_client.__enter__.return_value = mock_client
    mock_client.get.return_value = redir_resp
    with patch("app.services.url_guard.socket.getaddrinfo", return_value=public_dns), patch(
        "app.services.url_guard.httpx.Client", return_value=mock_client
    ):
        with pytest.raises(ValueError):
            safe_http_get("https://boards.greenhouse.io/acme/jobs/1")
    assert mock_client.get.call_count == 1


def test_production_encryption_secret_required_and_rotation_works():
    import pytest
    from app.services.user_keys import _fernet_from_secret, _get_fernet

    prod_cfg_missing = MagicMock(
        is_production=True,
        API_KEY_ENCRYPTION_SECRET="",
        API_KEY_ENCRYPTION_PREVIOUS_SECRET="",
        SUPABASE_SERVICE_ROLE_KEY="should-never-be-used",
    )
    with patch("app.services.user_keys.get_settings", return_value=prod_cfg_missing):
        with pytest.raises(RuntimeError, match="API_KEY_ENCRYPTION_SECRET"):
            _get_fernet()

    old_f = _fernet_from_secret("old-rotation-secret-123456")
    ciphertext = old_f.encrypt(b"gsk_rotated_secret_value").decode("utf-8")

    rotated_cfg = MagicMock(
        is_production=True,
        API_KEY_ENCRYPTION_SECRET="new-rotation-secret-987654",
        API_KEY_ENCRYPTION_PREVIOUS_SECRET="old-rotation-secret-123456",
    )
    with patch("app.services.user_keys.get_settings", return_value=rotated_cfg):
        mf = _get_fernet()
        assert mf.decrypt(ciphertext.encode("utf-8")).decode("utf-8") == "gsk_rotated_secret_value"


def test_cors_exact_allowlist_rejects_arbitrary_subdomains():
    from app.main import _get_allowed_origins

    prod_cfg = MagicMock(
        is_production=True,
        FRONTEND_URL="https://job-copilot-theta-seven.vercel.app/",
        ALLOWED_ORIGINS="https://custom.example.com",
    )
    origins = _get_allowed_origins(prod_cfg)
    assert origins == [
        "https://custom.example.com",
        "https://job-copilot-theta-seven.vercel.app",
    ]
    assert "http://localhost:3000" not in origins
    assert "https://evil.vercel.app" not in origins


def test_github_oauth_state_single_use_and_redirect_validation():
    from urllib.parse import parse_qs, urlparse
    from app.db import get_current_user_id

    cfg = MagicMock(
        is_production=False,
        GITHUB_CLIENT_ID="gh_client_123",
        GITHUB_CLIENT_SECRET="gh_secret_456",
        FRONTEND_URL="http://localhost:3000",
        ALLOWED_ORIGINS="",
    )
    fake_state_table: dict[str, dict] = {}

    class _FakeStateQuery:
        def __init__(self):
            self._action = None
            self._row = None
            self._filters = {}

        def insert(self, data):
            self._action = "insert"
            self._row = data
            return self

        def delete(self):
            self._action = "delete"
            return self

        def eq(self, key, val):
            self._filters[key] = val
            return self

        def execute(self):
            if self._action == "insert":
                fake_state_table[self._row["state"]] = dict(self._row)
                return MagicMock(data=[self._row])
            if self._action == "delete":
                row = fake_state_table.get(self._filters.get("state"))
                if row and row.get("user_id") == self._filters.get("user_id"):
                    del fake_state_table[row["state"]]
                    return MagicMock(data=[row])
                return MagicMock(data=[])
            return MagicMock(data=[])

    fake_sb = MagicMock()
    fake_sb.table.side_effect = lambda name: _FakeStateQuery() if name == "github_oauth_states" else MagicMock()

    app.dependency_overrides[get_current_user_id] = lambda: "user-oauth-1"
    try:
        with patch("app.main.get_settings", return_value=cfg), patch(
            "app.main.get_supabase", return_value=fake_sb
        ):
            bad_redir = client.get(
                "/api/github/oauth/url",
                params={"redirect_uri": "https://evil.example.com/knowledge"},
            )
            assert bad_redir.status_code == 400

            url_res = client.get(
                "/api/github/oauth/url",
                params={"redirect_uri": "http://localhost:3000/knowledge"},
            )
            assert url_res.status_code == 200
            parsed = urlparse(url_res.json()["url"])
            qs = parse_qs(parsed.query)
            state_val = qs["state"][0]
            assert state_val != "user-oauth-1"
            assert qs["scope"][0] == "read:user"

            # Wrong state rejected
            bad_state = client.post(
                "/api/github/oauth/callback",
                json={
                    "code": "gh-code-1",
                    "state": "tampered-state-value-123456",
                    "redirect_uri": "http://localhost:3000/knowledge",
                },
            )
            assert bad_state.status_code == 400

            # Valid single-use state exchanges token and encrypts it via user_api_keys
            tok_resp = MagicMock()
            tok_resp.json.return_value = {"access_token": "gho_real_oauth_token"}
            mock_http = MagicMock()
            mock_http.__enter__.return_value = mock_http
            mock_http.post.return_value = tok_resp

            with patch("httpx.Client", return_value=mock_http), patch(
                "app.main.list_github_repos", return_value=("octocat", [])
            ), patch("app.main.save_saved_github_credentials") as save_creds:
                ok_res = client.post(
                    "/api/github/oauth/callback",
                    json={
                        "code": "gh-code-1",
                        "state": state_val,
                        "redirect_uri": "http://localhost:3000/knowledge",
                    },
                )
            assert ok_res.status_code == 200
            save_creds.assert_called_once_with("user-oauth-1", "octocat", "gho_real_oauth_token")

            # Replaying same state must fail
            replay_res = client.post(
                "/api/github/oauth/callback",
                json={
                    "code": "gh-code-2",
                    "state": state_val,
                    "redirect_uri": "http://localhost:3000/knowledge",
                },
            )
            assert replay_res.status_code == 400
    finally:
        app.dependency_overrides.clear()


def test_github_credentials_encrypted_in_user_api_keys():
    from app.services.user_keys import decrypt_secret, save_saved_github_credentials

    profile_table = MagicMock()
    keys_table = MagicMock()
    sb = MagicMock()
    sb.table.side_effect = lambda name: profile_table if name == "user_profiles" else keys_table

    with patch("app.services.user_keys.get_supabase", return_value=sb):
        save_saved_github_credentials("u-gh", "octocat", "gho_secret_token")

    profile_update_arg = profile_table.update.call_args.args[0]
    assert profile_update_arg["github_username"] == "octocat"
    assert "github_token" not in profile_update_arg

    keys_upsert_arg = keys_table.upsert.call_args.args[0]
    assert keys_upsert_arg["user_id"] == "u-gh"
    assert keys_upsert_arg["github_token_enc"] != "gho_secret_token"
    assert decrypt_secret(keys_upsert_arg["github_token_enc"]) == "gho_secret_token"


def test_storage_key_isolation_blocks_traversal_and_cross_tenant():
    import pytest
    from app.services.object_storage import _assert_user_owned_key

    assert _assert_user_owned_key("user-1", "user-1/resume.pdf") == "user-1/resume.pdf"
    with pytest.raises(ValueError):
        _assert_user_owned_key("user-1", "user-2/resume.pdf")
    with pytest.raises(ValueError):
        _assert_user_owned_key("user-1", "user-1/../user-2/resume.pdf")


def test_rate_limiting_and_schema_validation():
    import uuid
    from app.db import get_current_user_id

    uid = f"rate-user-{uuid.uuid4()}"
    app.dependency_overrides[get_current_user_id] = lambda: uid
    try:
        # Schema enum checks
        bad_kb = client.post(
            "/api/kb",
            json={"title": "Test", "category": "invalid_cat", "content": "Details"},
        )
        assert bad_kb.status_code == 422

        bad_job = client.patch("/api/jobs/job-1", json={"status": "not_a_status"})
        assert bad_job.status_code == 422

        # Rate limit (max 15 calls / 60s for /api/keys/test)
        with patch(
            "app.main.test_provider_key",
            return_value={"ok": True, "provider": "groq", "message": "ok"},
        ):
            statuses = [
                client.post("/api/keys/test", json={"provider": "groq", "groq_api_key": "gsk_123"}).status_code
                for _ in range(16)
            ]
        assert all(s == 200 for s in statuses[:15])
        assert statuses[15] == 429
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize("remaining", [None, [{"github_token_enc": "still present"}], [{}], []])
def test_disconnect_requires_verified_removal(remaining):
    from app import main
    from fastapi import HTTPException

    with patch("app.services.user_keys.get_supabase") as db:
        query = db.return_value.table.return_value
        query.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = remaining
        if remaining == []:
            assert main.disconnect_github("owner") == {"connected": False}
            assert query.update.call_count == 2
        else:
            with pytest.raises(HTTPException) as exc:
                main.disconnect_github("owner")
            assert exc.value.status_code == 503
            assert query.update.call_count == 1
