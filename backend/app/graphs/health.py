"""Side-effect-free readiness check for a deployed graph revision."""
from functools import cache


@cache
def check_graphs() -> None:
    """Exercise the compiled routes once per process. Failures remain retryable."""
    from app.graphs.copilot import copilot_graph
    from app.graphs.daily_pipeline import daily_pipeline_graph

    def unexpected_provider(_user_id: str):
        raise RuntimeError("Graph check requested provider credentials")

    greeting = copilot_graph.invoke({"user_id": "probe", "conversation_id": "probe", "message": "hi"})
    if greeting["decision"].intent != "greeting" or not greeting["result"]:
        raise RuntimeError("Greeting route failed")

    # A cached decision, a duplicate and a short description must all bypass scoring.
    job = {"url": "https://example.org/jobs/1", "jd_markdown": "Applications are closed. " * 6}
    result = daily_pipeline_graph.invoke({
        "user_profile": {"user_id": "probe"}, "send_digest": False, "resume_step": "filter_jobs",
        "extracted_jobs": [job, dict(job), {"url": "https://example.org/jobs/2", "jd_markdown": ""}],
        "verified": {job["url"]: {"company_name": "Example", "priority_rank": 1,
                                  "verdict": "closed", "reason": "Applications closed."}},
    }, config={"configurable": {"load_keys": unexpected_provider}})
    if (result["filter_counts"] != {"closed": 1, "duplicate": 1, "listing": 1}
            or result["analyzed_jobs"] or result["email_status"] != "skipped_interactive_search"):
        raise RuntimeError("Screening or publication route failed")
