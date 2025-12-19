"""Configuration management using pydantic-settings."""

import logging
from functools import lru_cache
from typing import Optional

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

logger = logging.getLogger(__name__)


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
    )

    # Database
    database_url: str = Field(
        default="postgresql+asyncpg://localhost:5432/meridian",
        description="PostgreSQL connection URL with asyncpg driver",
    )

    # Redis
    redis_url: str = Field(
        default="redis://localhost:6379",
        description="Redis connection URL for message queue",
    )

    # Composio
    composio_api_key: Optional[str] = Field(
        default=None,
        description="Composio API key for auth and service integrations",
    )

    # AI/LLM
    anthropic_api_key: Optional[str] = Field(
        default=None,
        description="Anthropic API key for Claude",
    )

    # Twilio/WhatsApp
    twilio_account_sid: Optional[str] = Field(
        default=None,
        description="Twilio account SID",
    )
    twilio_auth_token: Optional[str] = Field(
        default=None,
        description="Twilio auth token",
    )
    twilio_whatsapp_number: Optional[str] = Field(
        default=None,
        description="Twilio WhatsApp sender number (E.164 format)",
    )

    # Trigger.dev
    trigger_api_key: Optional[str] = Field(
        default=None,
        description="Trigger.dev API key",
    )
    trigger_project_id: Optional[str] = Field(
        default=None,
        description="Trigger.dev project ID",
    )

    # Internal API
    api_token: Optional[str] = Field(
        default=None,
        description="Internal API token for authentication",
    )

    # JWT Authentication
    jwt_secret_key: str = Field(
        default="CHANGE_THIS_SECRET_IN_PRODUCTION",
        description="Secret key for JWT token signing",
    )
    jwt_algorithm: str = Field(
        default="HS256",
        description="Algorithm for JWT token signing",
    )
    jwt_expire_minutes: int = Field(
        default=10080,  # 7 days
        description="JWT token expiration time in minutes",
    )

    # Frontend
    frontend_url: str = Field(
        default="http://localhost:3000",
        description="Frontend URL for redirects",
    )

    # Service settings
    debug: bool = Field(
        default=False,
        description="Enable debug mode",
    )

    @field_validator("composio_api_key")
    @classmethod
    def validate_composio_api_key(cls, v: Optional[str]) -> Optional[str]:
        """Warn if Composio API key is missing."""
        if not v:
            logger.warning(
                "COMPOSIO_API_KEY is not configured. "
                "Service integrations (Gmail, Calendar, WhatsApp) will not work."
            )
        return v

    @field_validator("anthropic_api_key")
    @classmethod
    def validate_anthropic_api_key(cls, v: Optional[str]) -> Optional[str]:
        """Warn if Anthropic API key is missing."""
        if not v:
            logger.warning(
                "ANTHROPIC_API_KEY is not configured. "
                "AI agent features will not work."
            )
        return v

    def validate(self) -> None:
        """
        Validate configuration and log warnings for missing optional settings.

        This should be called during application startup to ensure all
        critical configuration is present and valid.
        """
        warnings = []

        # Check database URL (required)
        if not self.database_url:
            raise ValueError("DATABASE_URL is required")

        # Check Redis URL (required for message queue)
        if not self.redis_url:
            raise ValueError("REDIS_URL is required")

        # Check Twilio credentials (optional but needed for messaging)
        if not self.twilio_account_sid or not self.twilio_auth_token:
            warnings.append(
                "Twilio credentials (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN) not configured. "
                "Phone verification and messaging will not work."
            )
        elif not self.twilio_whatsapp_number:
            warnings.append(
                "TWILIO_WHATSAPP_NUMBER not configured. "
                "WhatsApp messaging and SMS will not work."
            )

        # Check Trigger.dev (optional but needed for background jobs)
        if not self.trigger_api_key or not self.trigger_project_id:
            warnings.append(
                "Trigger.dev credentials not configured. "
                "Background job processing will not work."
            )

        # Log all warnings
        for warning in warnings:
            logger.warning(warning)


@lru_cache
def get_settings() -> Settings:
    """Get cached settings instance."""
    return Settings()


settings = get_settings()
