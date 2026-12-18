import os
from functools import lru_cache
from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application configuration loaded from environment variables."""

    ENVIRONMENT: str = "development"
    SUPABASE_URL: str = ""
    SUPABASE_SERVICE_ROLE_KEY: str = ""
    GROQ_API_KEY: str = ""
    TAVILY_API_KEY: str = ""
    APIFY_API_TOKEN: str = ""
    APIFY_LINKEDIN_ACTOR: str = "harvestapi/linkedin-post-search"
    APIFY_X_ACTOR: str = "kaitoeasyapi/twitter-x-data-tweet-scraper-pay-per-result-cheapest"
    VOYAGE_API_KEY: str = ""
    UPSTASH_VECTOR_REST_URL: str = ""
    UPSTASH_VECTOR_REST_TOKEN: str = ""
    RESEND_API_KEY: str = ""
    FROM_EMAIL: str = "Opportunity Alert <onboarding@resend.dev>"
    FRONTEND_URL: str = "http://localhost:3000"
    ALLOWED_ORIGINS: str = ""
    CRON_SECRET: str = ""
    PERMANENT_DIGEST_HOUR_UTC: int = 3
    PERMANENT_DIGEST_MINUTE_UTC: int = 30
    API_KEY_ENCRYPTION_SECRET: str = ""
    API_KEY_ENCRYPTION_PREVIOUS_SECRET: str = ""
    GITHUB_CLIENT_ID: str = ""
    GITHUB_CLIENT_SECRET: str = ""
    GITHUB_CLIENT_PASSWORD: str = ""
    WORKER_MODE: str = "embedded"
    WORKER_POLL_INTERVAL_SECONDS: float = 1.0
    WORKER_LEASE_SECONDS: int = 60
    WORKER_HEARTBEAT_SECONDS: int = 15
    WORKER_MAX_CONCURRENT_RUNS: int = 3
    MAX_RUN_EVENTS_PER_RUN: int = 200

    @property
    def is_production(self) -> bool:
        env = (self.ENVIRONMENT or "").strip().lower()
        if env in ("production", "prod", "staging"):
            return True
        return os.getenv("RENDER", "").strip().lower() in ("1", "true", "yes")

    @model_validator(mode="after")
    def _normalize_github_secret(self) -> "Settings":
        if not self.GITHUB_CLIENT_SECRET and self.GITHUB_CLIENT_PASSWORD:
            self.GITHUB_CLIENT_SECRET = self.GITHUB_CLIENT_PASSWORD
        return self

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()
