from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Any

from config import settings


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def issue_token(user_email: str, role: str, secret: str, ttl_s: int = 300) -> dict[str, Any]:
    exp = int(time.time()) + ttl_s
    payload = {"email": user_email, "role": role, "exp": exp, "jti": secrets.token_hex(6)}
    raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    p_b64 = _b64url_encode(raw)
    sig = hmac.new(secret.encode("utf-8"), p_b64.encode("ascii"), hashlib.sha256).hexdigest()
    return {"token": f"{p_b64}.{sig}", "exp": exp, "payload": payload}


def verify_token(token: str, secret: str | None = None) -> dict[str, Any] | None:
    if not token or "." not in token:
        return None
    parts = token.split(".", 1)
    if len(parts) != 2:
        return None
    p_b64, sig = parts

    key = secret if secret is not None else settings.session_secret
    if not key:
        return None

    expected = hmac.new(key.encode("utf-8"), p_b64.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None

    try:
        payload = json.loads(_b64url_decode(p_b64).decode("utf-8"))
    except Exception:
        return None

    if not isinstance(payload, dict):
        return None
    if int(payload.get("exp", 0)) < int(time.time()):
        return None
    if not payload.get("email"):
        return None
    return payload


def is_origin_allowed(origin: str | None) -> bool:
    if not origin:
        return True  # Non-browser CLI/tests (still require valid token)
    return origin.rstrip("/") in {o.rstrip("/") for o in settings.allowed_origins}
