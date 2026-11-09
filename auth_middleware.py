"""Authentication helpers shared by the training and detection APIs."""

import hmac
import os
from datetime import datetime, timedelta
from functools import lru_cache

import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPBearer
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import JSONResponse

security = HTTPBearer(auto_error=False)
AUTH_COOKIE_NAME = "access_token"
PUBLIC_PATHS = {"/health", "/auth/login", "/auth/session", "/auth/logout"}


@lru_cache()
def get_auth_config():
    """Load and validate authentication settings once per process."""
    enabled = os.getenv("JWT_ENABLED", "false").lower() == "true"
    secret = os.getenv("JWT_SECRET", "")
    username = os.getenv("JWT_USERNAME", "")
    password = os.getenv("JWT_PASSWORD", "")

    if enabled:
        if len(secret) < 32 or secret == "your-secret-key-change-in-production":
            raise RuntimeError("JWT_SECRET must be a non-default secret of at least 32 characters")
        if not username or len(password) < 12:
            raise RuntimeError("JWT_USERNAME and a JWT_PASSWORD of at least 12 characters are required")

    return {
        "secret": secret,
        "username": username,
        "password": password,
        "enabled": enabled,
        "cookie_secure": os.getenv("JWT_COOKIE_SECURE", "false").lower() == "true",
        "algorithm": "HS256",
    }


def decode_token(token: str) -> dict:
    config = get_auth_config()
    return jwt.decode(token, config["secret"], algorithms=[config["algorithm"]])


def verify_credentials(username: str, password: str) -> bool:
    config = get_auth_config()
    return (
        hmac.compare_digest(username, config["username"])
        and hmac.compare_digest(password, config["password"])
    )


def create_token(data: dict, expires_hours: int = 24) -> str:
    config = get_auth_config()
    payload = {
        **data,
        "exp": datetime.utcnow() + timedelta(hours=expires_hours),
    }
    return jwt.encode(payload, config["secret"], algorithm=config["algorithm"])


async def verify_token(request: Request) -> dict:
    config = get_auth_config()
    if not config["enabled"]:
        return {"user": "anonymous"}

    token = request.cookies.get(AUTH_COOKIE_NAME)
    if not token:
        raise HTTPException(status_code=401, detail="缺少认证Token")

    try:
        return decode_token(token)
    except jwt.InvalidTokenError as exc:
        raise HTTPException(status_code=401, detail="无效或已过期的Token") from exc


async def get_current_user(token_data: dict = Depends(verify_token)) -> dict:
    return token_data


class JWTAuthenticationMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        config = get_auth_config()
        if (
            not config["enabled"]
            or request.method == "OPTIONS"
            or request.url.path in PUBLIC_PATHS
        ):
            return await call_next(request)

        token = request.cookies.get(AUTH_COOKIE_NAME)
        if not token:
            return JSONResponse(status_code=401, content={"detail": "缺少认证Token"})

        try:
            request.state.user = decode_token(token)
        except jwt.InvalidTokenError:
            return JSONResponse(status_code=401, content={"detail": "无效或已过期的Token"})

        return await call_next(request)
