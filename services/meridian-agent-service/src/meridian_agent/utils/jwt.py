"""JWT token utilities for authentication."""

import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

import jwt
from pydantic import BaseModel

from ..config import settings

logger = logging.getLogger(__name__)


class TokenData(BaseModel):
    """Data encoded in JWT token."""

    user_id: int
    entity_id: Optional[str] = None
    exp: Optional[datetime] = None


class TokenPayload(BaseModel):
    """Full JWT payload structure."""

    sub: str  # user_id as string
    entity_id: Optional[str] = None
    exp: datetime
    iat: datetime
    type: str = "access"


def create_access_token(
    user_id: int,
    entity_id: Optional[str] = None,
    expires_delta: Optional[timedelta] = None,
) -> str:
    """
    Create a JWT access token.

    Args:
        user_id: User ID to encode in token
        entity_id: Optional Composio entity ID
        expires_delta: Optional custom expiration time

    Returns:
        Encoded JWT token string
    """
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(
            minutes=settings.jwt_expire_minutes
        )

    payload = {
        "sub": str(user_id),
        "entity_id": entity_id,
        "exp": expire,
        "iat": datetime.now(timezone.utc),
        "type": "access",
    }

    token = jwt.encode(
        payload,
        settings.jwt_secret_key,
        algorithm=settings.jwt_algorithm,
    )

    return token


def decode_access_token(token: str) -> Optional[TokenData]:
    """
    Decode and validate a JWT access token.

    Args:
        token: JWT token string

    Returns:
        TokenData if valid, None if invalid/expired
    """
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret_key,
            algorithms=[settings.jwt_algorithm],
        )

        # Validate token type
        if payload.get("type") != "access":
            logger.warning("Invalid token type")
            return None

        user_id = payload.get("sub")
        if not user_id:
            logger.warning("Token missing subject (user_id)")
            return None

        return TokenData(
            user_id=int(user_id),
            entity_id=payload.get("entity_id"),
            exp=datetime.fromtimestamp(payload.get("exp", 0), tz=timezone.utc),
        )

    except jwt.ExpiredSignatureError:
        logger.warning("Token has expired")
        return None
    except jwt.InvalidTokenError as e:
        logger.warning(f"Invalid token: {e}")
        return None
    except (ValueError, TypeError) as e:
        logger.warning(f"Token decode error: {e}")
        return None


def create_refresh_token(
    user_id: int,
    expires_delta: Optional[timedelta] = None,
) -> str:
    """
    Create a JWT refresh token (longer-lived).

    Args:
        user_id: User ID to encode
        expires_delta: Optional custom expiration (default: 30 days)

    Returns:
        Encoded JWT refresh token
    """
    if expires_delta:
        expire = datetime.now(timezone.utc) + expires_delta
    else:
        expire = datetime.now(timezone.utc) + timedelta(days=30)

    payload = {
        "sub": str(user_id),
        "exp": expire,
        "iat": datetime.now(timezone.utc),
        "type": "refresh",
    }

    return jwt.encode(
        payload,
        settings.jwt_secret_key,
        algorithm=settings.jwt_algorithm,
    )


def decode_refresh_token(token: str) -> Optional[int]:
    """
    Decode and validate a JWT refresh token.

    Args:
        token: JWT refresh token string

    Returns:
        User ID if valid, None if invalid/expired
    """
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret_key,
            algorithms=[settings.jwt_algorithm],
        )

        if payload.get("type") != "refresh":
            return None

        user_id = payload.get("sub")
        if not user_id:
            return None

        return int(user_id)

    except (jwt.InvalidTokenError, ValueError, TypeError):
        return None
