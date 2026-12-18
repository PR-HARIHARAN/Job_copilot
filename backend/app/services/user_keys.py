import base64
import hashlib
import logging
import secrets
from dataclasses import dataclass
from datetime import datetime, timezone
from cryptography.fernet import Fernet, InvalidToken, MultiFernet
import httpx

from app.config import get_settings
from app.db import get_supabase
from app.services.url_guard import validate_upstash_url, normalize_and_validate_s3_endpoint

logger = logging.getLogger(__name__)

_EPHEMERAL_DEV_SECRET: str = secrets.token_urlsafe(32)

VALID_KEY_FIELDS = (
    "groq_api_key",
    "tavily_api_key",
    "voyage_api_key",
    "apify_api_token",
    "upstash_vector_rest_token",
    "smtp_app_password",
    "resend_api_key",
    "s3_access_key_id",
    "s3_secret_access_key",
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
    "openai/gpt-oss-20b": {
        "label": "OpenAI GPT-OSS 20B",
        "tag": "Higher Free Limit · Recommended",
        "summary": "Lighter and faster — uses fewer tokens per turn so you avoid limit errors on free tier.",
        "higher_limit": True,
        "priority": 2,
    },
    "qwen/qwen3.8-27b": {
        "label": "Qwen 3.8 27B",
        "tag": "Higher Throughput",
        "summary": "Fast compact reasoning model with strong structured output for job workflows.",
        "higher_limit": True,
        "priority": 3,
    },
    "qwen/qwen3-32b": {
        "label": "Qwen 3 32B",
        "tag": "High Request Limit",
        "summary": "Fast 32B reasoning model with generous RPM limits.",
        "higher_limit": True,
        "priority": 4,
    },
    "meta-llama/llama-4-scout-17b-16e-instruct": {
        "label": "Llama 4 Scout 17B",
        "tag": "Higher TPM",
        "summary": "Fast modern Llama 4 model with generous token throughput.",
        "higher_limit": True,
        "priority": 5,
    },
    "allam-2-7b": {
        "label": "ALLaM 2 7B",
        "tag": "Compact 7B",
        "summary": "Lightweight 7B model with fast responses.",
        "higher_limit": True,
        "priority": 6,
    },
    "llama-3.3-70b-versatile": {
        "label": "Llama 3.3 70B Versatile",
        "tag": "Balanced",
        "summary": "Strong writing and structured output across everyday job workflows.",
        "higher_limit": False,
        "priority": 7,
    },
    "openai/gpt-oss-120b": {
        "label": "OpenAI GPT-OSS 120B",
        "tag": "Best Quality",
        "summary": "Deepest reasoning for tricky resumes & tailored answers (~8K TPM free limit).",
        "higher_limit": False,
        "priority": 8,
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
    s3_endpoint_url: str = ""
    s3_bucket: str = ""
    s3_region: str = "auto"
    s3_access_key_id: str = ""
    s3_secret_access_key: str = ""
    using_user_keys: bool = False


def _fernet_from_secret(raw_secret: str) -> Fernet:
    digest = hashlib.sha256(raw_secret.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def _get_fernet() -> MultiFernet | Fernet:
    settings = get_settings()
    primary = (settings.API_KEY_ENCRYPTION_SECRET or "").strip()
    if settings.is_production and len(primary) < 16:
        raise RuntimeError(
            "API_KEY_ENCRYPTION_SECRET (minimum 16 characters) is mandatory outside local development."
        )
    if not primary:
        primary = (settings.SUPABASE_SERVICE_ROLE_KEY or "").strip() or _EPHEMERAL_DEV_SECRET

    primary_fernet = _fernet_from_secret(primary)
    previous = (settings.API_KEY_ENCRYPTION_PREVIOUS_SECRET or "").strip()
    if previous and previous != primary:
        return MultiFernet([primary_fernet, _fernet_from_secret(previous)])
    return primary_fernet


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
    """Resolve user's decrypted BYOK API keys strictly from DB (never fall back to server .env keys)."""
    row = _fetch_raw_row(user_id)

    u_groq = decrypt_secret(row.get("groq_api_key_enc", ""))
    u_tavily = decrypt_secret(row.get("tavily_api_key_enc", ""))
    u_voyage = decrypt_secret(row.get("voyage_api_key_enc", ""))
    u_apify = decrypt_secret(row.get("apify_api_token_enc", ""))
    u_upstash_url = (row.get("upstash_vector_rest_url") or "").strip().rstrip("/")
    u_upstash_token = decrypt_secret(row.get("upstash_vector_rest_token_enc", ""))
    u_smtp_pw = decrypt_secret(row.get("smtp_app_password_enc", ""))
    u_resend = decrypt_secret(row.get("resend_api_key_enc", ""))
    u_s3_endpoint = (row.get("s3_endpoint_url") or "").strip().rstrip("/")
    u_s3_bucket = (row.get("s3_bucket") or "").strip()
    u_s3_region = (row.get("s3_region") or "").strip() or "auto"
    u_s3_access_id = decrypt_secret(row.get("s3_access_key_id_enc", ""))
    u_s3_secret = decrypt_secret(row.get("s3_secret_access_key_enc", ""))

    has_any_user_key = any(
        [
            u_groq,
            u_tavily,
            u_voyage,
            u_apify,
            u_upstash_url,
            u_upstash_token,
            u_smtp_pw,
            u_resend,
            u_s3_bucket,
            u_s3_access_id,
            u_s3_secret,
        ]
    )

    return UserRuntimeKeys(
        groq_api_key=u_groq,
        groq_model=(row.get("groq_model") or "").strip() or DEFAULT_GROQ_MODEL,
        tavily_api_key=u_tavily,
        voyage_api_key=u_voyage,
        apify_api_token=u_apify,
        upstash_vector_rest_url=u_upstash_url,
        upstash_vector_rest_token=u_upstash_token,
        email_provider=(row.get("email_provider") or "smtp"),
        smtp_email=(row.get("smtp_email") or "").strip(),
        smtp_app_password=u_smtp_pw,
        resend_api_key=u_resend,
        from_email=(row.get("from_email") or "").strip() or "Job Copilot <onboarding@resend.dev>",
        s3_endpoint_url=u_s3_endpoint,
        s3_bucket=u_s3_bucket,
        s3_region=u_s3_region,
        s3_access_key_id=u_s3_access_id,
        s3_secret_access_key=u_s3_secret,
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
        "s3_access_key_id": decrypt_secret(row.get("s3_access_key_id_enc", "")),
        "s3_secret_access_key": decrypt_secret(row.get("s3_secret_access_key_enc", "")),
    }

    return {
        "permanent_digest_hour_utc": settings.PERMANENT_DIGEST_HOUR_UTC,
        "permanent_digest_minute_utc": settings.PERMANENT_DIGEST_MINUTE_UTC,
        "groq_model": (row.get("groq_model") or "").strip() or DEFAULT_GROQ_MODEL,
        "email_provider": row.get("email_provider") or "smtp",
        "smtp_email": row.get("smtp_email") or "",
        "from_email": row.get("from_email") or "",
        "upstash_vector_rest_url": row.get("upstash_vector_rest_url") or "",
        "s3_endpoint_url": row.get("s3_endpoint_url") or "",
        "s3_bucket": row.get("s3_bucket") or "",
        "s3_region": row.get("s3_region") or "auto",
        "keys": {
            "groq_api_key": {
                "configured": bool(dec["groq"]),
                "server_fallback": False,
                "masked": mask_secret(dec["groq"]),
            },
            "tavily_api_key": {
                "configured": bool(dec["tavily"]),
                "server_fallback": False,
                "masked": mask_secret(dec["tavily"]),
            },
            "voyage_api_key": {
                "configured": bool(dec["voyage"]),
                "server_fallback": False,
                "masked": mask_secret(dec["voyage"]),
            },
            "apify_api_token": {
                "configured": bool(dec["apify"]),
                "server_fallback": False,
                "masked": mask_secret(dec["apify"]),
            },
            "upstash_vector_rest_token": {
                "configured": bool(dec["upstash_vector"]),
                "server_fallback": False,
                "masked": mask_secret(dec["upstash_vector"]),
            },
            "smtp_app_password": {
                "configured": bool(dec["smtp_app_password"]),
                "server_fallback": False,
                "masked": mask_secret(dec["smtp_app_password"]),
            },
            "resend_api_key": {
                "configured": bool(dec["resend"]),
                "server_fallback": False,
                "masked": mask_secret(dec["resend"]),
            },
            "s3_access_key_id": {
                "configured": bool(dec["s3_access_key_id"]),
                "server_fallback": False,
                "masked": mask_secret(dec["s3_access_key_id"]),
            },
            "s3_secret_access_key": {
                "configured": bool(dec["s3_secret_access_key"]),
                "server_fallback": False,
                "masked": mask_secret(dec["s3_secret_access_key"]),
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
        "s3_endpoint_url": existing.get("s3_endpoint_url") or "",
        "s3_bucket": existing.get("s3_bucket") or "",
        "s3_region": existing.get("s3_region") or "auto",
        "s3_access_key_id_enc": existing.get("s3_access_key_id_enc", ""),
        "s3_secret_access_key_enc": existing.get("s3_secret_access_key_enc", ""),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }

    for field in VALID_KEY_FIELDS:
        raw_val = (payload.get(field) or "").strip()
        if raw_val:
            record[f"{field}_enc"] = encrypt_secret(raw_val)

    if payload.get("groq_model") is not None and payload["groq_model"].strip():
        record["groq_model"] = payload["groq_model"].strip()
    if payload.get("upstash_vector_rest_url") is not None:
        clean_upstash = payload["upstash_vector_rest_url"].strip().rstrip("/")
        if clean_upstash:
            clean_upstash = validate_upstash_url(clean_upstash)
        record["upstash_vector_rest_url"] = clean_upstash
    if payload.get("email_provider") in ("smtp", "resend"):
        record["email_provider"] = payload["email_provider"]
    if payload.get("smtp_email") is not None:
        record["smtp_email"] = payload["smtp_email"].strip()[:320]
    if payload.get("from_email") is not None:
        record["from_email"] = payload["from_email"].strip()[:320]
    if payload.get("s3_endpoint_url") is not None:
        clean_s3 = payload["s3_endpoint_url"].strip().rstrip("/")
        if clean_s3:
            clean_s3 = normalize_and_validate_s3_endpoint(clean_s3)
        record["s3_endpoint_url"] = clean_s3
    if payload.get("s3_bucket") is not None:
        record["s3_bucket"] = payload["s3_bucket"].strip()[:128]
    if payload.get("s3_region") is not None:
        record["s3_region"] = (payload["s3_region"].strip() or "auto")[:64]

    if "github_token_enc" in existing:
        record["github_token_enc"] = existing.get("github_token_enc", "")

    try:
        supabase.table("user_api_keys").upsert(record).execute()
    except Exception as exc:
        err_str = str(exc)
        optional_cols = (
            "groq_model",
            "s3_endpoint_url",
            "s3_bucket",
            "s3_region",
            "s3_access_key_id_enc",
            "s3_secret_access_key_enc",
            "github_token_enc",
        )
        missing = [c for c in optional_cols if c in err_str]
        if missing:
            logger.warning("user_api_keys missing column(s) %s; saving available fields cleanly", missing)
            for col in missing:
                record.pop(col, None)
            supabase.table("user_api_keys").upsert(record).execute()
        else:
            raise
    return get_user_keys_status(user_id)


def fetch_available_groq_models(api_key: str) -> dict:
    """Query Groq's /v1/models with the user's key and return usable chat models sorted with higher-limit picks first."""
    clean_key = (api_key or "").strip()
    if not clean_key:
        raise ValueError("Enter your Groq API key first so we can check your available models.")

    with httpx.Client(timeout=10.0, follow_redirects=False) as client:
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
        is_higher = bool(guide["higher_limit"]) if guide else (
            "7b" in lower_id
            or "8b" in lower_id
            or "20b" in lower_id
            or "27b" in lower_id
            or "32b" in lower_id
            or "scout" in lower_id
        )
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


def test_provider_key(user_id: str, provider: str, overrides: dict | None = None) -> dict:
    """Verify whether a BYOK API credential (entered override or user's own saved key) is actively working."""
    ov = overrides or {}
    row = _fetch_raw_row(user_id)
    clean_provider = (provider or "").strip().lower()

    def _pick(ov_key: str, enc_col: str, plain_col: str | None = None) -> tuple[str, str]:
        raw = (ov.get(ov_key) or "").strip()
        if raw:
            return raw, "entered"
        saved = (
            (row.get(plain_col) or "").strip()
            if plain_col
            else decrypt_secret(row.get(enc_col, ""))
        )
        if saved:
            return saved, "saved"
        return "", "missing"

    if clean_provider == "groq":
        key, _source = _pick("groq_api_key", "groq_api_key_enc")
        if not key:
            return {"ok": False, "provider": "groq", "message": "Enter a Groq API key first."}
        model_info = fetch_available_groq_models(key)
        selected_model = (ov.get("groq_model") or "").strip() or (row.get("groq_model") or "").strip() or model_info["recommended_model"]
        with httpx.Client(timeout=12.0, follow_redirects=False) as client:
            chat_resp = client.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json={
                    "model": selected_model,
                    "messages": [{"role": "user", "content": "Reply with OK"}],
                    "max_tokens": 4,
                    "temperature": 0,
                },
            )
        if chat_resp.status_code in (401, 403):
            return {"ok": False, "provider": "groq", "message": "Groq rejected this API key. Check that you copied the full gsk_... key."}
        if chat_resp.status_code == 429:
            return {
                "ok": False,
                "provider": "groq",
                "message": f"Key is valid, but {selected_model} hit a temporary rate limit. Try switching to another Higher Limit model.",
                "models": model_info["models"],
                "recommended_model": model_info["recommended_model"],
            }
        if chat_resp.status_code >= 400:
            detail = ""
            try:
                detail = ((chat_resp.json() or {}).get("error") or {}).get("message", "")
            except Exception:
                detail = chat_resp.text[:140]
            return {
                "ok": False,
                "provider": "groq",
                "message": f"Groq model '{selected_model}' test failed: {detail or f'HTTP {chat_resp.status_code}'}",
                "models": model_info["models"],
                "recommended_model": model_info["recommended_model"],
            }
        return {
            "ok": True,
            "provider": "groq",
            "message": f"Working! Verified your Groq key and tested {selected_model} ({len(model_info['models'])} models ready).",
            "models": model_info["models"],
            "recommended_model": model_info["recommended_model"],
        }

    if clean_provider == "apify":
        token, _source = _pick("apify_api_token", "apify_api_token_enc")
        if not token:
            return {"ok": False, "provider": "apify", "message": "Enter an Apify API token first."}
        with httpx.Client(timeout=10.0, follow_redirects=False) as client:
            resp = client.get(
                "https://api.apify.com/v2/users/me",
                headers={"Authorization": f"Bearer {token}"},
            )
        if resp.status_code in (401, 403):
            return {"ok": False, "provider": "apify", "message": "Apify rejected this token. Check Settings -> API & Integrations in Apify Console."}
        if resp.status_code >= 400:
            return {"ok": False, "provider": "apify", "message": f"Apify check failed (HTTP {resp.status_code})."}
        data = (resp.json() or {}).get("data") or {}
        username = data.get("username") or data.get("email") or "Apify user"
        return {"ok": True, "provider": "apify", "message": f"Working! Connected to Apify account (@{username})."}

    if clean_provider == "tavily":
        key, _source = _pick("tavily_api_key", "tavily_api_key_enc")
        if not key:
            return {"ok": False, "provider": "tavily", "message": "Enter a Tavily API key first."}
        with httpx.Client(timeout=10.0, follow_redirects=False) as client:
            resp = client.get(
                "https://api.tavily.com/usage",
                headers={"Authorization": f"Bearer {key}"},
            )
        if resp.status_code in (401, 403):
            return {"ok": False, "provider": "tavily", "message": "Tavily rejected this key. Make sure it starts with tvly- and is active."}
        if resp.status_code >= 400:
            return {"ok": False, "provider": "tavily", "message": f"Tavily check failed (HTTP {resp.status_code})."}
        usage = resp.json() or {}
        key_usage = (usage.get("key") or {}).get("usage")
        limit = (usage.get("account") or {}).get("plan_limit")
        extra = f" (used {key_usage}/{limit} credits)" if key_usage is not None and limit else ""
        return {"ok": True, "provider": "tavily", "message": f"Working! Tavily web search key is active{extra}."}

    if clean_provider == "voyage":
        key, _source = _pick("voyage_api_key", "voyage_api_key_enc")
        if not key:
            return {"ok": False, "provider": "voyage", "message": "Enter a Voyage AI API key first."}
        with httpx.Client(timeout=12.0, follow_redirects=False) as client:
            resp = client.post(
                "https://api.voyageai.com/v1/embeddings",
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json={"input": ["health check"], "model": "voyage-3-lite", "input_type": "query"},
            )
        if resp.status_code in (401, 403):
            return {"ok": False, "provider": "voyage", "message": "Voyage AI rejected this key. Double-check your pa-... key."}
        if resp.status_code >= 400:
            return {"ok": False, "provider": "voyage", "message": f"Voyage AI check failed (HTTP {resp.status_code})."}
        emb_data = (resp.json() or {}).get("data") or []
        dims = len(emb_data[0].get("embedding") or []) if emb_data else 0
        return {"ok": True, "provider": "voyage", "message": f"Working! Voyage AI generated a {dims}-dim embedding."}

    if clean_provider == "upstash":
        url, _ = _pick("upstash_vector_rest_url", "", plain_col="upstash_vector_rest_url")
        token, _ = _pick("upstash_vector_rest_token", "upstash_vector_rest_token_enc")
        url = url.rstrip("/")
        if not url or not token:
            return {"ok": False, "provider": "upstash", "message": "Enter both your Upstash Vector URL and REST Token first."}
        try:
            url = validate_upstash_url(url)
        except ValueError as exc:
            return {"ok": False, "provider": "upstash", "message": str(exc)}
        with httpx.Client(timeout=10.0, follow_redirects=False) as client:
            resp = client.get(
                f"{url}/info",
                headers={"Authorization": f"Bearer {token}"},
            )
        if resp.status_code in (401, 403):
            return {"ok": False, "provider": "upstash", "message": "Upstash rejected this token. Check your REST Token."}
        if resp.status_code >= 400:
            return {"ok": False, "provider": "upstash", "message": f"Could not reach Upstash Vector index (HTTP {resp.status_code}). Check URL."}
        info = (resp.json() or {}).get("result") or {}
        dense_info = info.get("denseIndex") if isinstance(info.get("denseIndex"), dict) else {}
        dims = int(info.get("dimension") or dense_info.get("dimension") or 0)
        sim = str(info.get("similarityFunction") or dense_info.get("similarityFunction") or "")
        vecs = int(info.get("vectorCount") or 0)
        index_type = str(info.get("indexType") or "").upper()
        has_sparse = bool(info.get("sparseIndex")) or "SPARSE" in index_type or index_type == "HYBRID"
        embedding_model = str(info.get("embeddingModel") or dense_info.get("embeddingModel") or "").strip()
        if has_sparse:
            return {
                "ok": False,
                "provider": "upstash",
                "message": "This Upstash index is Hybrid/Sparse. Create a Dense Custom index with 512 dimensions (Cosine, No embedding model) for Voyage embeddings.",
            }
        if dims and dims != 512:
            return {
                "ok": False,
                "provider": "upstash",
                "message": f"Connected, but your index has {dims} dimensions. Create an index with 512 dimensions (Cosine) for Voyage embeddings.",
            }
        if embedding_model:
            return {
                "ok": False,
                "provider": "upstash",
                "message": f"Your Upstash index uses built-in embedding model '{embedding_model}'. Create a Custom index (512 dimensions, Cosine, No embedding model) for Voyage embeddings.",
            }
        return {
            "ok": True,
            "provider": "upstash",
            "message": f"Working! Upstash Vector ready ({dims or 512} dims, {sim or 'COSINE'}, {vecs} stored vectors).",
        }

    if clean_provider == "resend":
        key, _ = _pick("resend_api_key", "resend_api_key_enc")
        from_email = (ov.get("from_email") or "").strip() or (row.get("from_email") or "").strip() or "Job Copilot <onboarding@resend.dev>"
        if not key:
            return {"ok": False, "provider": "resend", "message": "Enter a Resend API key first."}
        with httpx.Client(timeout=10.0, follow_redirects=False) as client:
            resp = client.get(
                "https://api.resend.com/domains",
                headers={"Authorization": f"Bearer {key}"},
            )
            if resp.status_code in (401, 403):
                err_name = ""
                err_msg = ""
                try:
                    err_json = resp.json() or {}
                    err_name = str(err_json.get("name") or "").lower()
                    err_msg = str(err_json.get("message") or "")
                except Exception:
                    err_msg = resp.text[:160]

                is_send_only = (
                    "restricted" in err_name
                    or "restricted" in err_msg.lower()
                    or "only send emails" in err_msg.lower()
                )
                if is_send_only:
                    # Sending-Access keys cannot read GET /domains; verify via POST /emails instead.
                    target_email = (ov.get("test_to_email") or "").strip()
                    if not target_email:
                        try:
                            prof = (
                                get_supabase()
                                .table("user_profiles")
                                .select("email")
                                .eq("user_id", user_id)
                                .maybe_single()
                                .execute()
                            )
                            target_email = ((prof.data or {}).get("email") or "").strip()
                        except Exception:
                            target_email = ""
                    target_email = target_email or "delivered@resend.dev"

                    send_resp = client.post(
                        "https://api.resend.com/emails",
                        headers={
                            "Authorization": f"Bearer {key}",
                            "Content-Type": "application/json",
                        },
                        json={
                            "from": from_email,
                            "to": [target_email],
                            "subject": "Job Copilot — Resend API Test",
                            "text": "Your Resend Sending-Access key is connected and ready for daily 9:00 AM IST job alerts.",
                        },
                    )
                    if send_resp.status_code in (200, 201):
                        return {
                            "ok": True,
                            "provider": "resend",
                            "message": f"Working! Verified Sending-Access key and sent a test email to {target_email}.",
                        }
                    s_msg = ""
                    try:
                        s_msg = str((send_resp.json() or {}).get("message") or "")
                    except Exception:
                        s_msg = send_resp.text[:160]
                    if send_resp.status_code == 403 and (
                        "your own email" in s_msg.lower() or "testing emails" in s_msg.lower()
                    ):
                        return {
                            "ok": True,
                            "provider": "resend",
                            "message": f"Working! Your Sending-Access key is valid. Note: {s_msg}",
                        }
                    if send_resp.status_code == 401:
                        return {
                            "ok": False,
                            "provider": "resend",
                            "message": s_msg or "Resend rejected this API key.",
                        }
                    return {
                        "ok": False,
                        "provider": "resend",
                        "message": f"API key verified, but sender check failed: {s_msg or f'HTTP {send_resp.status_code}'}",
                    }

                return {
                    "ok": False,
                    "provider": "resend",
                    "message": err_msg or "Resend rejected this key. Make sure it starts with re_ and is active.",
                }
            if resp.status_code >= 400:
                return {"ok": False, "provider": "resend", "message": f"Resend check failed (HTTP {resp.status_code})."}
            domains = (resp.json() or {}).get("data") or []
            verified_domains = [
                d.get("name", "")
                for d in domains
                if isinstance(d, dict) and d.get("status") == "verified"
            ]
            if from_email and "@" in from_email:
                email_part = from_email.split("<")[-1].rstrip(">").strip()
                domain = email_part.split("@")[-1].lower()
                if domain != "resend.dev" and domain not in [d.lower() for d in verified_domains]:
                    return {
                        "ok": False,
                        "provider": "resend",
                        "message": (
                            f"API key works, but '{domain}' is not verified in Resend yet. "
                            + (
                                f"Verified domains: {', '.join(verified_domains)}."
                                if verified_domains
                                else "Verify your domain in Resend or use onboarding@resend.dev for testing."
                            )
                        ),
                    }
            domain_note = (
                f" Verified domain(s): {', '.join(verified_domains)}."
                if verified_domains
                else " No custom domain verified yet (use onboarding@resend.dev to test sending to your own Resend email)."
            )
            return {"ok": True, "provider": "resend", "message": f"Working! Resend API key is valid.{domain_note}"}

    if clean_provider == "s3":
        from app.services.object_storage import test_s3_connection

        endpoint, _ = _pick("s3_endpoint_url", "", plain_col="s3_endpoint_url")
        bucket, _ = _pick("s3_bucket", "", plain_col="s3_bucket")
        region, _ = _pick("s3_region", "", plain_col="s3_region")
        access_id, _ = _pick("s3_access_key_id", "s3_access_key_id_enc")
        secret_key, _ = _pick("s3_secret_access_key", "s3_secret_access_key_enc")
        return test_s3_connection(endpoint, bucket, region or "auto", access_id, secret_key)

    raise ValueError(f"Unsupported API provider: {provider}")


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


def get_saved_github_credentials(user_id: str) -> tuple[str, str]:
    """Read GitHub username from user_profiles and encrypted GitHub token from user_api_keys."""
    supabase = get_supabase()
    username = ""
    try:
        prof = (
            supabase.table("user_profiles")
            .select("github_username")
            .eq("user_id", user_id)
            .maybe_single()
            .execute()
        )
        username = ((prof.data or {}).get("github_username") or "").strip()
    except Exception:
        username = ""

    row = _fetch_raw_row(user_id)
    token = decrypt_secret(row.get("github_token_enc", ""))
    return username, token


def save_saved_github_credentials(user_id: str, username: str, token: str | None = None) -> None:
    """Persist GitHub username to user_profiles and encrypt GitHub token in user_api_keys."""
    supabase = get_supabase()
    now_iso = datetime.now(timezone.utc).isoformat()
    supabase.table("user_profiles").update(
        {
            "github_username": (username or "").strip()[:120],
            "updated_at": now_iso,
        }
    ).eq("user_id", user_id).execute()

    if token is not None and token.strip():
        supabase.table("user_api_keys").upsert(
            {
                "user_id": user_id,
                "github_token_enc": encrypt_secret(token),
                "updated_at": now_iso,
            }
        ).execute()


def clear_saved_github_credentials(user_id: str) -> None:
    """Clear GitHub username and encrypted GitHub token."""
    supabase = get_supabase()
    now_iso = datetime.now(timezone.utc).isoformat()
    try:
        supabase.table("user_profiles").update(
            {"github_username": "", "updated_at": now_iso}
        ).eq("user_id", user_id).execute()
    except Exception:
        pass
    try:
        supabase.table("user_api_keys").update(
            {"github_token_enc": "", "updated_at": now_iso}
        ).eq("user_id", user_id).execute()
    except Exception:
        pass
