from fastapi.testclient import TestClient
from app.main import _extract_text_from_bytes, _strip_latex_to_text, app
from app.graphs.daily_pipeline import _detect_ats
from app.services.emailer import build_digest_html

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
    assert "HIGH-PRIORITY DIGEST" in html
    assert "Open Copilot &amp; Draft Answers" in html
    assert "https://app.example.com/jobs/job-1" in html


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
