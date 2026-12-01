from functools import lru_cache
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application configuration loaded from environment variables."""

    SUPABASE_URL: str = ""
    SUPABASE_SERVICE_ROLE_KEY: str = ""
    GROQ_API_KEY: str = ""
    TAVILY_API_KEY: str = ""
    APIFY_API_TOKEN: str = ""
    APIFY_LINKEDIN_ACTOR: str = "harvestapi/linkedin-post-search"
    APIFY_X_ACTOR: str = "kaitoeasyapi/twitter-x-data-tweet-scraper-pay-per-result-cheapest"
    VOYAGE_API_KEY: str = ""
    RESEND_API_KEY: str = ""
    FROM_EMAIL: str = "Opportunity Alert <onboarding@resend.dev>"
    FRONTEND_URL: str = "http://localhost:3000"
    CRON_SECRET: str = ""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()
