import base64
import hashlib
import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from cryptography.fernet import Fernet, InvalidToken
import httpx

from app.config import get_settings
from app.db import get_supabase

logger = logging.getLogger(__name__)

VALID_KEY_FIELDS = (
    "groq_api_key",
    "tavily_api_key",
    "voyage_api_key",
    "apify_api_token",
    "upstash_vector_rest_token",
    "smtp_app_password",
    "resend_api_key",
)


DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b"

_NON_CHAT_MODEL_TOKENS = (
    "whisper",
    "tts",
    "playai",
    "orpheus",
    "guard",
    "safeguard",
    "prompt-guard",
)

_GROQ_MODEL_GUIDANCE: dict[str, dict] = {
    "llama-3.1-8b-instant": {
        "label": "Llama 3.1 8B Instant",
        "tag": "Highest Free Limit",
        "summary": "Fastest replies with the most generous daily request allowance on Groq.",
        "higher_limit": True,
        "priority": 1,
    },
    "qwen/qwen3-32b": {
        "label": "Qwen 3 32B",
        "tag": "Higher Request Limit",
        "summary": "60 requests/min on free tier — strong reasoning with high availability.",
        "higher_limit": True,
        "priority": 2,
    },
    "openai/gpt-oss-20b": {
        "label": "OpenAI GPT-OSS 20B",
        "tag": "Higher Token Headroom · Recommended",
        "summary": "Lighter and faster — uses fewer tokens per turn so you hit fewer limit errors.",
        "higher_limit": True,
        "priority": 3,
    },
    "meta-llama/llama-4-scout-17b-16e-instruct": {
        "label": "Llama 4 Scout 17B",
        "tag": "Higher TPM",
        "summary": "Fast modern Llama 4 model with generous token throughput.",
        "higher_limit": True,
        "priority": 4,
    },
    "llama-3.3-70b-versatile": {
        "label": "Llama 3.3 70B Versatile",
        "tag": "Balanced",
        "summary": "Strong writing and structured output across everyday job workflows.",
        "higher_limit": False,
        "priority": 5,
    },
    "openai/gpt-oss-120b": {
        "label": "OpenAI GPT-OSS 120B",
        "tag": "Smartest Quality",
        "summary": "Deepest reasoning for resumes & answers (~8K tokens/min free limit).",
        "higher_limit": False,
        "priority": 6,
    },
}


@dataclass
class UserRuntimeKeys:
    groq_api_key: str = ""
    groq_model: str = DEFAULT_GROQ_MODEL
    tavily_api_key: str = ""
    voyage_api_key: str = ""
    apify_api_token: str = ""
    upstash_vector_rest_url: str = ""
    upstash_vector_rest_token: str = ""
    email_provider: str = "smtp"
    smtp_email: str = ""
    smtp_app_password: str = ""
    resend_api_key: str = ""
    from_email: str = ""
    using_user_keys: bool = False


def _get_fernet() -> Fernet:
    settings = get_settings()
    raw_secret = (
        settings.API_KEY_ENCRYPTION_SECRET
        or settings.SUPABASE_SERVICE_ROLE_KEY
        or "job-copilot-local-dev-key"
    )
    digest = hashlib.sha256(raw_secret.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_secret(plaintext: str) -> str:
    clean = (plaintext or "").strip()
    if not clean:
        return ""
    return _get_fernet().encrypt(clean.encode("utf-8")).decode("utf-8")


def decrypt_secret(ciphertext: str) -> str:
    clean = (ciphertext or "").strip()
    if not clean:
        return ""
    try:
        return _get_fernet().decrypt(clean.encode("utf-8")).decode("utf-8")
    except (InvalidToken, ValueError):
        logger.warning("Failed to decrypt stored API key")
        return ""


def mask_secret(plaintext: str) -> str:
    clean = (plaintext or "").strip()
    if not clean:
        return ""
    if len(clean) <= 10:
        return "••••"
    return f"{clean[:4]}••••{clean[-4:]}"


def _fetch_raw_row(user_id: str) -> dict:
    supabase = get_supabase()
    try:
        resp = (
            supabase.table("user_api_keys")
            .select("*")
            .eq("user_id", user_id)
            .maybe_single()
            .execute()
        )
        return resp.data or {}
    except Exception as exc:
        logger.warning("user_api_keys lookup fallback (migration pending?): %s", exc)
        return {}


def get_effective_keys(user_id: str) -> UserRuntimeKeys:
    """Resolve user's decrypted API keys from DB, falling back to server .env defaults."""
    settings = get_settings()
    row = _fetch_raw_row(user_id)

    u_groq = decrypt_secret(row.get("groq_api_key_enc", ""))
    u_tavily = decrypt_secret(row.get("tavily_api_key_enc", ""))
    u_voyage = decrypt_secret(row.get("voyage_api_key_enc", ""))
    u_apify = decrypt_secret(row.get("apify_api_token_enc", ""))
    u_upstash_url = (row.get("upstash_vector_rest_url") or "").strip().rstrip("/")
    u_upstash_token = decrypt_secret(row.get("upstash_vector_rest_token_enc", ""))
    u_smtp_pw = decrypt_secret(row.get("smtp_app_password_enc", ""))
    u_resend = decrypt_secret(row.get("resend_api_key_enc", ""))

    has_any_user_key = any(
        [u_groq, u_tavily, u_voyage, u_apify, u_upstash_url, u_upstash_token, u_smtp_pw, u_resend]
    )

    return UserRuntimeKeys(
        groq_api_key=u_groq or settings.GROQ_API_KEY,
        groq_model=(row.get("groq_model") or "").strip() or DEFAULT_GROQ_MODEL,
        tavily_api_key=u_tavily or settings.TAVILY_API_KEY,
        voyage_api_key=u_voyage or settings.VOYAGE_API_KEY,
        apify_api_token=u_apify or settings.APIFY_API_TOKEN,
        upstash_vector_rest_url=u_upstash_url or (settings.UPSTASH_VECTOR_REST_URL or "").strip().rstrip("/"),
        upstash_vector_rest_token=u_upstash_token or settings.UPSTASH_VECTOR_REST_TOKEN,
        email_provider=(row.get("email_provider") or "smtp"),
        smtp_email=(row.get("smtp_email") or "").strip(),
        smtp_app_password=u_smtp_pw,
        resend_api_key=u_resend or settings.RESEND_API_KEY,
        from_email=(row.get("from_email") or "").strip() or settings.FROM_EMAIL,
        using_user_keys=has_any_user_key,
    )


def get_user_keys_status(user_id: str) -> dict:
    """Return masked BYOK key status for frontend Settings UI (never returns raw secrets)."""
    settings = get_settings()
    row = _fetch_raw_row(user_id)

    dec = {
        "groq": decrypt_secret(row.get("groq_api_key_enc", "")),
        "tavily": decrypt_secret(row.get("tavily_api_key_enc", "")),
        "voyage": decrypt_secret(row.get("voyage_api_key_enc", "")),
        "apify": decrypt_secret(row.get("apify_api_token_enc", "")),
        "upstash_vector": decrypt_secret(row.get("upstash_vector_rest_token_enc", "")),
        "smtp_app_password": decrypt_secret(row.get("smtp_app_password_enc", "")),
        "resend": decrypt_secret(row.get("resend_api_key_enc", "")),
    }

    return {
        "permanent_digest_hour_utc": settings.PERMANENT_DIGEST_HOUR_UTC,
        "permanent_digest_minute_utc": settings.PERMANENT_DIGEST_MINUTE_UTC,
        "groq_model": (row.get("groq_model") or "").strip() or DEFAULT_GROQ_MODEL,
        "email_provider": row.get("email_provider") or "smtp",
        "smtp_email": row.get("smtp_email") or "",
        "from_email": row.get("from_email") or "",
        "upstash_vector_rest_url": row.get("upstash_vector_rest_url") or "",
        "keys": {
            "groq_api_key": {
                "configured": bool(dec["groq"]),
                "server_fallback": bool(settings.GROQ_API_KEY),
                "masked": mask_secret(dec["groq"]),
            },
            "tavily_api_key": {
                "configured": bool(dec["tavily"]),
                "server_fallback": bool(settings.TAVILY_API_KEY),
                "masked": mask_secret(dec["tavily"]),
            },
            "voyage_api_key": {
                "configured": bool(dec["voyage"]),
                "server_fallback": bool(settings.VOYAGE_API_KEY),
                "masked": mask_secret(dec["voyage"]),
            },
            "apify_api_token": {
                "configured": bool(dec["apify"]),
                "server_fallback": bool(settings.APIFY_API_TOKEN),
                "masked": mask_secret(dec["apify"]),
            },
            "upstash_vector_rest_token": {
                "configured": bool(dec["upstash_vector"]),
                "server_fallback": bool(settings.UPSTASH_VECTOR_REST_TOKEN and settings.UPSTASH_VECTOR_REST_URL),
                "masked": mask_secret(dec["upstash_vector"]),
            },
            "smtp_app_password": {
                "configured": bool(dec["smtp_app_password"]),
                "server_fallback": False,
                "masked": mask_secret(dec["smtp_app_password"]),
            },
            "resend_api_key": {
                "configured": bool(dec["resend"]),
                "server_fallback": bool(settings.RESEND_API_KEY),
                "masked": mask_secret(dec["resend"]),
            },
        },
        "updated_at": row.get("updated_at"),
    }


def upsert_user_keys(user_id: str, payload: dict) -> dict:
    """Encrypt non-empty secret fields and upsert into user_api_keys without overwriting untouched secrets."""
    supabase = get_supabase()
    existing = _fetch_raw_row(user_id)

    record: dict = {
        "user_id": user_id,
        "groq_api_key_enc": existing.get("groq_api_key_enc", ""),
        "groq_model": (existing.get("groq_model") or "").strip() or DEFAULT_GROQ_MODEL,
        "tavily_api_key_enc": existing.get("tavily_api_key_enc", ""),
        "voyage_api_key_enc": existing.get("voyage_api_key_enc", ""),
        "apify_api_token_enc": existing.get("apify_api_token_enc", ""),
        "upstash_vector_rest_url": existing.get("upstash_vector_rest_url") or "",
        "upstash_vector_rest_token_enc": existing.get("upstash_vector_rest_token_enc", ""),
        "smtp_app_password_enc": existing.get("smtp_app_password_enc", ""),
        "resend_api_key_enc": existing.get("resend_api_key_enc", ""),
        "email_provider": existing.get("email_provider") or "smtp",
        "smtp_email": existing.get("smtp_email") or "",
        "from_email": existing.get("from_email") or "",
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }

    for field in VALID_KEY_FIELDS:
        raw_val = (payload.get(field) or "").strip()
        if raw_val:
            record[f"{field}_enc"] = encrypt_secret(raw_val)

    if payload.get("groq_model") is not None and payload["groq_model"].strip():
        record["groq_model"] = payload["groq_model"].strip()
    if payload.get("upstash_vector_rest_url") is not None:
        record["upstash_vector_rest_url"] = payload["upstash_vector_rest_url"].strip().rstrip("/")
    if payload.get("email_provider") in ("smtp", "resend"):
        record["email_provider"] = payload["email_provider"]
    if payload.get("smtp_email") is not None:
        record["smtp_email"] = payload["smtp_email"].strip()
    if payload.get("from_email") is not None:
        record["from_email"] = payload["from_email"].strip()

    try:
        supabase.table("user_api_keys").upsert(record).execute()
    except Exception as exc:
        if "groq_model" in str(exc):
            logger.warning("user_api_keys.groq_model column missing; saving without it until SQL migration runs")
            record.pop("groq_model", None)
            supabase.table("user_api_keys").upsert(record).execute()
        else:
            raise
    return get_user_keys_status(user_id)


def fetch_available_groq_models(api_key: str) -> dict:
    """Query Groq's /v1/models with the user's key and return usable chat models sorted with higher-limit picks first."""
    clean_key = (api_key or "").strip()
    if not clean_key:
        raise ValueError("Enter your Groq API key first so we can check your available models.")

    with httpx.Client(timeout=10.0) as client:
        resp = client.get(
            "https://api.groq.com/openai/v1/models",
            headers={"Authorization": f"Bearer {clean_key}"},
        )

    if resp.status_code in (401, 403):
        raise ValueError("Groq rejected this API key. Double-check that you copied the full gsk_... key.")
    if resp.status_code >= 400:
        raise ValueError(f"Could not fetch models from Groq (HTTP {resp.status_code}).")

    raw_models = (resp.json() or {}).get("data") or []
    options: list[dict] = []
    for item in raw_models:
        if item.get("active") is False:
            continue
        model_id = (item.get("id") or "").strip()
        if not model_id:
            continue
        lower_id = model_id.lower()
        if any(tok in lower_id for tok in _NON_CHAT_MODEL_TOKENS):
            continue

        guide = _GROQ_MODEL_GUIDANCE.get(model_id)
        ctx = int(item.get("context_window") or 0)
        is_higher = bool(guide["higher_limit"]) if guide else ("8b" in lower_id or "20b" in lower_id or "32b" in lower_id or "scout" in lower_id)
        options.append(
            {
                "id": model_id,
                "label": guide["label"] if guide else model_id,
                "tag": guide["tag"] if guide else ("Higher Throughput" if is_higher else "Available"),
                "summary": (
                    guide["summary"]
                    if guide
                    else f"Context window: {ctx:,} tokens · Provider: {item.get('owned_by') or 'Groq'}."
                ),
                "higher_limit": is_higher,
                "context_window": ctx,
                "_priority": guide["priority"] if guide else (10 if is_higher else 20),
            }
        )

    options.sort(key=lambda m: (m["_priority"], m["id"]))
    for opt in options:
        opt.pop("_priority", None)

    recommended_id = next((o["id"] for o in options if o["higher_limit"]), options[0]["id"] if options else DEFAULT_GROQ_MODEL)
    return {"models": options, "recommended_model": recommended_id}


def clear_user_key(user_id: str, key_name: str) -> dict:
    """Clear a single stored secret key for the user."""
    if key_name not in VALID_KEY_FIELDS:
        raise ValueError(f"Unsupported key field: {key_name}")
    supabase = get_supabase()
    supabase.table("user_api_keys").update(
        {
            f"{key_name}_enc": "",
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
    ).eq("user_id", user_id).execute()
    return get_user_keys_status(user_id)
