from typing import Literal

from pydantic import BaseModel, Field
from typing_extensions import NotRequired, TypedDict


Intent = Literal[
    "greeting", "help", "general_question", "answer", "explain_match", "review_resume", "review_tasks",
    "find_jobs", "continue_search", "show_search", "import_job", "tailor_resume", "set_status", "save_answer",
]


class Decision(BaseModel):
    intent: Intent = "answer"
    job_match_id: str = ""
    target_confident: bool = False
    status: Literal[
        "new", "saved", "ready_to_apply", "applied", "shortlisted",
        "interview", "offer", "closed", "rejected",
    ] | None = None
    question: str = ""
    answer: str = ""
    import_url: str = ""
    search_locations: list[str] | None = Field(default=None, max_length=12)
    search_roles: list[str] = Field(default_factory=list, max_length=8)


class Clarification(BaseModel):
    field: Literal["target_roles", "resume", "job", "job_url", "stage", "answer"]
    prompt: str


class RouteRequest(Decision):
    """Classify the current Copilot message and capture explicitly supplied inputs."""

    intent: Intent


class CandidateJob(TypedDict):
    id: str
    company: NotRequired[str | None]
    title: NotRequired[str | None]
    status: NotRequired[str | None]
    match_score: NotRequired[int | None]
    summary: NotRequired[str | None]
    missing_keywords: NotRequired[list[str] | None]


class HistoryTurn(TypedDict):
    role: Literal["user", "assistant"]
    content: str
    job_match_id: NotRequired[str | None]
    clarification: NotRequired[str | None]


class ChatSearch(BaseModel):
    proposal_id: str
    immediate: bool
    status: str
    roles: list[str] = Field(default_factory=list)
    run_id: str = ""
    attempt: int = 0
    job_ids: list[str] = Field(default_factory=list)
    scoring_counts: dict[str, int] = Field(default_factory=dict)
    filter_counts: dict[str, int] = Field(default_factory=dict)
    error: str = ""

    def summary(self) -> str:
        checks = f" Screening outcomes: {self.filter_counts}." if self.filter_counts else ""
        if self.scoring_counts:
            checks += f" Remaining scoring: {self.scoring_counts}."
        return f"Search for {self.roles}: {self.status}. Matched job IDs: {self.job_ids}.{checks} {self.error}"


class CopilotState(BaseModel):
    """Shared state for one turn. Ownership and history come from the server."""

    user_id: str = Field(min_length=1)
    conversation_id: str = Field(min_length=1)
    message: str = Field(min_length=1, max_length=8000)
    turn_id: str = ""
    job_hint_id: str | None = None
    job_match_id: str | None = None
    candidate_jobs: list[CandidateJob] = Field(default_factory=list)
    recent_history: list[HistoryTurn] = Field(default_factory=list)
    recent_search: ChatSearch | None = None
    decision: Decision = Field(default_factory=Decision)
    clarification: Clarification | None = None
    context: str = ""
    result: str = ""
