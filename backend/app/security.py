"""Passwords, photographer JWTs and small hashing helpers."""
import hashlib
import hmac
import time
import uuid

import bcrypt
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .config import get_settings

_bearer = HTTPBearer(auto_error=False)
TOKEN_TTL = 30 * 24 * 3600


def hash_password(pw: str) -> str:
    return bcrypt.hashpw(pw.encode()[:72], bcrypt.gensalt(rounds=12)).decode()


def verify_password(pw: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(pw.encode()[:72], hashed.encode())
    except ValueError:
        return False


def create_token(user_id: uuid.UUID, tenant_id: uuid.UUID) -> str:
    now = int(time.time())
    payload = {"sub": str(user_id), "tid": str(tenant_id), "iat": now, "exp": now + TOKEN_TTL}
    return jwt.encode(payload, get_settings().secret_key, algorithm="HS256")


class CurrentUser:
    def __init__(self, user_id: uuid.UUID, tenant_id: uuid.UUID):
        self.user_id = user_id
        self.tenant_id = tenant_id


def current_user(creds: HTTPAuthorizationCredentials | None = Depends(_bearer)) -> CurrentUser:
    if creds is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not logged in")
    try:
        data = jwt.decode(creds.credentials, get_settings().secret_key, algorithms=["HS256"])
        return CurrentUser(uuid.UUID(data["sub"]), uuid.UUID(data["tid"]))
    except (jwt.PyJWTError, KeyError, ValueError):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired, please log in again")


def ip_hash(ip: str) -> str:
    """Store a keyed hash, never the raw IP address."""
    return hmac.new(get_settings().secret_key.encode(), ip.encode(), hashlib.sha256).hexdigest()[:32]
