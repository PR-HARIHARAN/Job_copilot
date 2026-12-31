import logging
import re
from typing import Any
from uuid import uuid4

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from app.db import get_supabase
from app.services.url_guard import normalize_and_validate_s3_endpoint
from app.services.user_keys import UserRuntimeKeys, get_effective_keys

logger = logging.getLogger(__name__)

_S3_PREFIX = "s3:"
_B2_ENDPOINT_RE = re.compile(r"s3\.([a-z0-9-]+)\.backblazeb2\.com", re.IGNORECASE)


def normalize_s3_endpoint(raw_url: str) -> str:
    return normalize_and_validate_s3_endpoint(raw_url)


def _assert_user_owned_key(user_id: str, object_key: str) -> str:
    clean = (object_key or "").strip().lstrip("/")
    if not clean or ".." in clean.split("/") or not clean.startswith(f"{user_id}/"):
        raise ValueError("Invalid object key scope for this user.")
    return clean


def derive_s3_region(endpoint_url: str, region: str) -> str:
    clean_region = (region or "").strip()
    m = _B2_ENDPOINT_RE.search(endpoint_url or "")
    if m and (not clean_region or clean_region.lower() == "auto"):
        return m.group(1)
    if clean_region:
        return clean_region
    if not endpoint_url or "amazonaws.com" in (endpoint_url or "").lower():
        return "us-east-1"
    return "auto"


def is_s3_configured(keys: UserRuntimeKeys | None) -> bool:
    if not keys:
        return False
    return bool(
        (keys.s3_bucket or "").strip()
        and (keys.s3_access_key_id or "").strip()
        and (keys.s3_secret_access_key or "").strip()
    )


def build_s3_client(
    endpoint_url: str,
    region: str,
    access_key_id: str,
    secret_access_key: str,
):
    norm_endpoint = normalize_s3_endpoint(endpoint_url)
    resolved_region = derive_s3_region(norm_endpoint, region)
    cfg = Config(
        signature_version="s3v4",
        s3={"addressing_style": "path" if "backblazeb2.com" in norm_endpoint.lower() else "auto"},
        retries={"max_attempts": 2, "mode": "standard"},
        request_checksum_calculation="when_required",
        response_checksum_validation="when_required",
    )
    kwargs: dict[str, Any] = {
        "aws_access_key_id": access_key_id.strip(),
        "aws_secret_access_key": secret_access_key.strip(),
        "region_name": resolved_region,
        "config": cfg,
    }
    if norm_endpoint:
        kwargs["endpoint_url"] = norm_endpoint
    return boto3.client("s3", **kwargs)


def test_s3_connection(
    endpoint_url: str,
    bucket: str,
    region: str,
    access_key_id: str,
    secret_access_key: str,
) -> dict:
    """Verify read/write access on an S3-compatible bucket (Backblaze B2, Tigris, R2, AWS S3)."""
    clean_bucket = (bucket or "").strip()
    clean_key_id = (access_key_id or "").strip()
    clean_secret = (secret_access_key or "").strip()
    if not clean_bucket or not clean_key_id or not clean_secret:
        return {
            "ok": False,
            "provider": "s3",
            "message": "Enter Bucket Name, Access Key ID, and Secret Access Key first.",
        }

    try:
        norm_endpoint = normalize_s3_endpoint(endpoint_url)
    except ValueError as exc:
        return {"ok": False, "provider": "s3", "message": str(exc)}

    try:
        client = build_s3_client(norm_endpoint, region, clean_key_id, clean_secret)
        probe_key = f"_job_copilot_healthcheck-{uuid4().hex}.txt"
        client.put_object(
            Bucket=clean_bucket,
            Key=probe_key,
            Body=b"ok",
            ContentType="text/plain",
        )
        try:
            client.get_object(Bucket=clean_bucket, Key=probe_key)
        finally:
            client.delete_object(Bucket=clean_bucket, Key=probe_key)
        resolved_region = derive_s3_region(norm_endpoint, region)
        return {
            "ok": True,
            "provider": "s3",
            "message": f"Working! Verified read & write access to bucket '{clean_bucket}' ({resolved_region}).",
        }
    except ClientError as exc:
        err = exc.response.get("Error") or {}
        code = str(err.get("Code") or exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode") or "")
        if code in ("403", "AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch"):
            is_b2 = "backblazeb2.com" in norm_endpoint.lower()
            looks_like_master_b2 = is_b2 and (len(clean_key_id) < 20 or not clean_secret.startswith("K"))
            if looks_like_master_b2:
                return {
                    "ok": False,
                    "provider": "s3",
                    "message": (
                        f"Access denied ({code}): Backblaze Master Application Keys cannot be used with S3. "
                        f"In Backblaze B2, go to App Keys -> Add a New Application Key (keyID starts with 005... "
                        f"and applicationKey starts with K005...) with Read & Write access on bucket '{clean_bucket}'."
                    ),
                }
            return {
                "ok": False,
                "provider": "s3",
                "message": f"Access denied ({code}). Check your Access Key ID, Secret Key, Endpoint URL, and ensure Read+Write permission on bucket '{clean_bucket}'.",
            }
        if code in ("404", "NoSuchBucket"):
            return {
                "ok": False,
                "provider": "s3",
                "message": f"Bucket '{clean_bucket}' not found. Double-check the exact Bucket Name and Endpoint URL region.",
            }
        return {"ok": False, "provider": "s3", "message": "S3 rejected the storage check. Verify bucket access and region."}
    except BotoCoreError:
        return {"ok": False, "provider": "s3", "message": "Could not reach S3. Check the endpoint and region."}
    except Exception:
        return {"ok": False, "provider": "s3", "message": "S3 check failed. Verify the connection settings and retry."}


def upload_resume_object(
    user_id: str,
    object_key: str,
    data: bytes,
    content_type: str,
) -> str | None:
    """Upload resume bytes to the user's BYOK S3 bucket if configured, otherwise Supabase Storage."""
    safe_key = _assert_user_owned_key(user_id, object_key)
    keys = get_effective_keys(user_id)
    if is_s3_configured(keys):
        try:
            client = build_s3_client(
                keys.s3_endpoint_url,
                keys.s3_region,
                keys.s3_access_key_id,
                keys.s3_secret_access_key,
            )
            client.put_object(
                Bucket=keys.s3_bucket.strip(),
                Key=safe_key,
                Body=data,
                ContentType=content_type,
            )
            return f"{_S3_PREFIX}{safe_key}"
        except Exception as exc:
            logger.warning("BYOK S3 upload failed (%s), falling back to Supabase Storage: %s", safe_key, exc)

    supabase = get_supabase()
    try:
        supabase.storage.from_("resumes").upload(
            safe_key, data, {"content-type": content_type}
        )
        return safe_key
    except Exception as exc:
        logger.warning("Supabase storage upload failed (%s): %s", safe_key, exc)
        return None


def create_resume_signed_url(
    user_id: str,
    storage_path: str | None,
    expires_in: int = 3600,
    *, download: bool = False,
) -> str | None:
    """Create a temporary signed URL for S3 ('s3:...') or Supabase Storage object paths."""
    if not storage_path:
        return None

    if storage_path.startswith(_S3_PREFIX):
        key = _assert_user_owned_key(user_id, storage_path[len(_S3_PREFIX) :])
        keys = get_effective_keys(user_id)
        if not is_s3_configured(keys):
            return None
        try:
            client = build_s3_client(
                keys.s3_endpoint_url,
                keys.s3_region,
                keys.s3_access_key_id,
                keys.s3_secret_access_key,
            )
            params: dict[str, Any] = {
                "Bucket": keys.s3_bucket.strip(),
                "Key": key,
            }
            if key.lower().endswith(".pdf"):
                params["ResponseContentType"] = "application/pdf"
                params["ResponseContentDisposition"] = "attachment" if download else "inline"
            return client.generate_presigned_url(
                "get_object",
                Params=params,
                ExpiresIn=expires_in,
            )
        except Exception as exc:
            logger.warning("BYOK S3 presign failed for %s: %s", key, exc)
            return None

    safe_sb_path = _assert_user_owned_key(user_id, storage_path)
    supabase = get_supabase()
    try:
        signed = supabase.storage.from_("resumes").create_signed_url(
            safe_sb_path, expires_in, options={"download": "resume.pdf"} if download else None
        )
        return signed.get("signedURL") or signed.get("signedUrl")
    except Exception as exc:
        logger.warning("Supabase signed URL failed for %s: %s", safe_sb_path, exc)
        return None


def delete_resume_objects(user_id: str, paths: list[str | None]) -> None:
    """Delete objects cleanly from BYOK S3 and/or Supabase Storage."""
    s3_keys: list[str] = []
    sb_paths: list[str] = []
    for p in paths:
        if not p:
            continue
        if p.startswith(_S3_PREFIX):
            s3_keys.append(_assert_user_owned_key(user_id, p[len(_S3_PREFIX) :]))
        else:
            sb_paths.append(_assert_user_owned_key(user_id, p))

    if s3_keys:
        keys = get_effective_keys(user_id)
        if is_s3_configured(keys):
            try:
                client = build_s3_client(
                    keys.s3_endpoint_url,
                    keys.s3_region,
                    keys.s3_access_key_id,
                    keys.s3_secret_access_key,
                )
                for k in s3_keys:
                    client.delete_object(Bucket=keys.s3_bucket.strip(), Key=k)
            except Exception as exc:
                logger.warning("BYOK S3 delete failed: %s", exc)

    if sb_paths:
        supabase = get_supabase()
        try:
            supabase.storage.from_("resumes").remove(sb_paths)
        except Exception as exc:
            logger.warning("Supabase storage delete failed: %s", exc)


def list_user_resume_objects(user_id: str, limit: int = 100) -> list[str]:
    """List up to `limit` resume storage paths owned by `user_id` across S3 and Supabase Storage."""
    bounded = max(1, min(int(limit), 500))
    paths: list[str] = []

    keys = get_effective_keys(user_id)
    if is_s3_configured(keys):
        try:
            client = build_s3_client(
                keys.s3_endpoint_url,
                keys.s3_region,
                keys.s3_access_key_id,
                keys.s3_secret_access_key,
            )
            resp = client.list_objects_v2(
                Bucket=keys.s3_bucket.strip(),
                Prefix=f"{user_id}/",
                MaxKeys=bounded,
            )
            for item in resp.get("Contents") or []:
                k = item.get("Key") or ""
                if k.startswith(f"{user_id}/"):
                    paths.append(f"{_S3_PREFIX}{k}")
        except Exception as exc:
            logger.warning("BYOK S3 list_objects_v2 failed for user %s: %s", user_id, exc)

    remaining = max(0, bounded - len(paths))
    if remaining > 0:
        supabase = get_supabase()
        try:
            items = supabase.storage.from_("resumes").list(path=user_id, options={"limit": remaining}) or []
            for item in items:
                name = (item.get("name") or "").strip()
                if name and not name.startswith("."):
                    paths.append(f"{user_id}/{name}")
        except Exception as exc:
            logger.warning("Supabase storage list failed for user %s: %s", user_id, exc)

    return paths[:bounded]
