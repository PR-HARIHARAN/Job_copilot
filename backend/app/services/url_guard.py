import ipaddress
import logging
import socket
from urllib.parse import urljoin, urlsplit

import httpx

logger = logging.getLogger(__name__)

UPSTASH_ALLOWED_SUFFIXES: tuple[str, ...] = ("upstash.io",)

S3_ALLOWED_EXACT_HOSTS: tuple[str, ...] = (
    "storage.googleapis.com",
    "fly.storage.tigris.dev",
)

S3_ALLOWED_SUFFIXES: tuple[str, ...] = (
    "backblazeb2.com",
    "r2.cloudflarestorage.com",
    "tigris.dev",
    "amazonaws.com",
    "digitaloceanspaces.com",
)

_BLOCKED_HOSTNAMES: set[str] = {
    "localhost",
    "localhost.localdomain",
    "metadata.google.internal",
    "metadata",
    "instance-data",
}

_DISALLOWED_PORTS: set[int] = {
    22,
    23,
    25,
    53,
    111,
    135,
    139,
    445,
    3306,
    5432,
    6379,
    9200,
    11211,
    27017,
}


def _is_public_ip(ip_str: str) -> bool:
    try:
        ip_obj = ipaddress.ip_address(ip_str.split("%", 1)[0])
    except ValueError:
        return False

    if (
        not ip_obj.is_global
        or ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    ):
        return False

    mapped = getattr(ip_obj, "ipv4_mapped", None)
    if mapped is not None and not _is_public_ip(str(mapped)):
        return False

    six_to_four = getattr(ip_obj, "sixtofour", None)
    if six_to_four is not None and not _is_public_ip(str(six_to_four)):
        return False

    return True


def _matches_allowed_host(
    hostname: str,
    allowed_exact_hosts: tuple[str, ...] | None,
    allowed_host_suffixes: tuple[str, ...] | None,
) -> bool:
    if not allowed_exact_hosts and not allowed_host_suffixes:
        return True
    if allowed_exact_hosts and hostname in allowed_exact_hosts:
        return True
    if allowed_host_suffixes:
        for suffix in allowed_host_suffixes:
            clean_suffix = suffix.lstrip(".").lower()
            if hostname == clean_suffix or hostname.endswith(f".{clean_suffix}"):
                return True
    return False


def validate_external_url(
    raw_url: str,
    *,
    allow_http: bool = False,
    allowed_exact_hosts: tuple[str, ...] | None = None,
    allowed_host_suffixes: tuple[str, ...] | None = None,
    label: str = "URL",
) -> str:
    """Validate URL scheme, credentials, host allowlist, and resolved public IP addresses."""
    clean = (raw_url or "").strip()
    if not clean or len(clean) > 2048:
        raise ValueError(f"Enter a valid {label}.")

    if any(ch.isspace() for ch in clean):
        raise ValueError(f"{label} must not contain whitespace.")

    parsed = urlsplit(clean)
    scheme = (parsed.scheme or "").lower()
    allowed_schemes = ("https", "http") if allow_http else ("https",)
    if scheme not in allowed_schemes:
        expected = "http:// or https://" if allow_http else "https://"
        raise ValueError(f"{label} must start with {expected}.")

    if parsed.username is not None or parsed.password is not None or "@" in parsed.netloc:
        raise ValueError(f"{label} must not contain embedded credentials.")

    host = (parsed.hostname or "").strip().rstrip(".").lower()
    if not host or len(host) > 253:
        raise ValueError(f"{label} is missing a valid hostname.")

    if host in _BLOCKED_HOSTNAMES or host.endswith((".localhost", ".local", ".internal")):
        raise ValueError(f"{label} cannot point to local or internal hostnames.")

    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(f"{label} has an invalid port.") from exc

    if port is not None:
        if port < 1 or port > 65535 or port in _DISALLOWED_PORTS:
            raise ValueError(f"{label} uses a disallowed network port.")
        if not allow_http and port not in (443,):
            raise ValueError(f"{label} must use standard HTTPS port 443.")

    if not _matches_allowed_host(host, allowed_exact_hosts, allowed_host_suffixes):
        raise ValueError(f"{label} hostname '{host}' is not an allowed provider endpoint.")

    # Reject raw private/loopback IP literals directly
    try:
        ip_literal = ipaddress.ip_address(host.split("%", 1)[0])
        if not _is_public_ip(str(ip_literal)):
            raise ValueError(f"{label} cannot target private, loopback, or metadata IP addresses.")
        return clean
    except ValueError as exc:
        if "private, loopback" in str(exc):
            raise

    # Resolve DNS and verify all A/AAAA records point to public, globally routable IPs
    target_port = port or (443 if scheme == "https" else 80)
    try:
        infos = socket.getaddrinfo(host, target_port, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise ValueError(f"Could not resolve {label} hostname '{host}'.") from exc

    resolved_ips = {info[4][0] for info in infos if info and len(info) >= 5 and info[4]}
    if not resolved_ips:
        raise ValueError(f"Could not resolve public IP for {label} hostname '{host}'.")

    for ip_str in resolved_ips:
        if not _is_public_ip(ip_str):
            raise ValueError(
                f"{label} resolves to a private, loopback, or reserved IP address and is blocked."
            )

    return clean


def validate_upstash_url(raw_url: str) -> str:
    clean = (raw_url or "").strip().rstrip("/")
    return validate_external_url(
        clean,
        allow_http=False,
        allowed_host_suffixes=UPSTASH_ALLOWED_SUFFIXES,
        label="Upstash Vector URL",
    ).rstrip("/")


def normalize_and_validate_s3_endpoint(raw_url: str) -> str:
    clean = (raw_url or "").strip().rstrip("/")
    if not clean:
        return ""
    if "://" not in clean:
        clean = f"https://{clean}"
    return validate_external_url(
        clean,
        allow_http=False,
        allowed_exact_hosts=S3_ALLOWED_EXACT_HOSTS,
        allowed_host_suffixes=S3_ALLOWED_SUFFIXES,
        label="S3 Endpoint URL",
    ).rstrip("/")


def validate_public_web_url(raw_url: str, *, label: str = "URL") -> str:
    return validate_external_url(
        raw_url,
        allow_http=True,
        label=label,
    )


def safe_http_get(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = 12.0,
    max_redirects: int = 4,
    label: str = "Target URL",
) -> httpx.Response:
    """Perform an SSRF-safe HTTP GET validating the initial URL and every redirect target."""
    current = validate_public_web_url(url, label=label)
    with httpx.Client(http2=False, follow_redirects=False, timeout=timeout) as client:
        for _ in range(max_redirects + 1):
            validate_public_web_url(current, label=label)
            resp = client.get(current, headers=headers)
            if resp.status_code in (301, 302, 303, 307, 308):
                location = (resp.headers.get("location") or "").strip()
                if not location:
                    return resp
                current = urljoin(current, location)
                continue
            return resp
    raise ValueError(f"Too many redirects when fetching {label}.")
