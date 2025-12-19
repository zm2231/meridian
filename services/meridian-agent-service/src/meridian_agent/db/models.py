"""SQLAlchemy ORM models for the agent service."""

from datetime import datetime
from typing import Any, Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
    Index,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    """Base class for all ORM models."""

    pass


# ============================================================
# EXISTING TABLES (read-only from agent service)
# ============================================================


class User(Base):
    """User model - core identity."""

    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    email: Mapped[Optional[str]] = mapped_column(String, unique=True, nullable=True)
    phone_number: Mapped[Optional[str]] = mapped_column(String, unique=True, nullable=True)
    phone_verified_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    primary_auth_method: Mapped[str] = mapped_column(String, default="email")
    name: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    avatar_url: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    auth_provider: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    auth_provider_id: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    # Relationships
    profile: Mapped[Optional["UserProfile"]] = relationship("UserProfile", back_populates="user", uselist=False)
    composio_entity: Mapped[Optional["ComposioEntity"]] = relationship("ComposioEntity", back_populates="user", uselist=False)
    conversations: Mapped[list["AgentConversation"]] = relationship("AgentConversation", back_populates="user")
    delivery_schedules: Mapped[list["BriefDeliverySchedule"]] = relationship("BriefDeliverySchedule", back_populates="user")


class UserProfile(Base):
    """User profile - personalization data."""

    __tablename__ = "user_profiles"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id", ondelete="CASCADE"), unique=True)
    work: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    interests: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    geography: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    preferences: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    current_focus: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    # Relationships
    user: Mapped["User"] = relationship("User", back_populates="profile")


class Report(Base):
    """Report/Brief model - generated briefs."""

    __tablename__ = "reports"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    title: Mapped[str] = mapped_column(Text)
    content: Mapped[str] = mapped_column(Text)
    total_articles: Mapped[int] = mapped_column(Integer)
    total_sources: Mapped[int] = mapped_column(Integer)
    used_articles: Mapped[int] = mapped_column(Integer)
    used_sources: Mapped[int] = mapped_column(Integer)
    tldr: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    clustering_params: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)
    model_author: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


# ============================================================
# AGENT SERVICE TABLES
# ============================================================


class PhoneAuth(Base):
    """Phone authentication verification codes."""

    __tablename__ = "phone_auth"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    phone_number: Mapped[str] = mapped_column(String, nullable=False, index=True)
    verification_code: Mapped[str] = mapped_column(String, nullable=False, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False)
    verified_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class ComposioEntity(Base):
    """Composio entity - links users to Composio."""

    __tablename__ = "composio_entities"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True)
    entity_id: Mapped[str] = mapped_column(String, nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)

    # Relationships
    user: Mapped[Optional["User"]] = relationship("User", back_populates="composio_entity")


class ComposioConnection(Base):
    """Composio connections - track service connections."""

    __tablename__ = "composio_connections"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    composio_entity_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    app_name: Mapped[str] = mapped_column(String, nullable=False)  # 'GMAIL', 'GOOGLECALENDAR', etc.
    connection_id: Mapped[str] = mapped_column(String, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    connected_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    last_used_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    __table_args__ = (
        UniqueConstraint("user_id", "app_name", name="composio_connections_user_app_unique"),
    )


class AgentConversation(Base):
    """Agent conversation sessions."""

    __tablename__ = "agent_conversations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True, index=True)
    composio_entity_id: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    channel: Mapped[str] = mapped_column(String, nullable=False)  # 'whatsapp', 'sms', 'web'
    context: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    current_brief_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("reports.id"), nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    last_activity_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    ended_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    # Relationships
    user: Mapped[Optional["User"]] = relationship("User", back_populates="conversations")
    messages: Mapped[list["AgentMessage"]] = relationship("AgentMessage", back_populates="conversation")
    current_brief: Mapped[Optional["Report"]] = relationship("Report")


class AgentMessage(Base):
    """Individual messages in agent conversations."""

    __tablename__ = "agent_messages"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    conversation_id: Mapped[int] = mapped_column(Integer, ForeignKey("agent_conversations.id", ondelete="CASCADE"), nullable=False)
    role: Mapped[str] = mapped_column(String, nullable=False)  # 'user', 'interaction_agent', 'execution_agent', 'system'
    content: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String, default="pending")  # 'pending', 'processing', 'completed', 'failed'
    agent_type: Mapped[Optional[str]] = mapped_column(String, nullable=True)  # 'brief', 'email', 'calendar', 'whatsapp'
    tool_calls: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB, nullable=True)
    metadata: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    processed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    # Relationships
    conversation: Mapped["AgentConversation"] = relationship("AgentConversation", back_populates="messages")

    __table_args__ = (
        Index("agent_messages_conversation_idx", "conversation_id", "created_at"),
    )


class ExecutionBatch(Base):
    """Execution batches for parallel agent coordination."""

    __tablename__ = "execution_batches"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    conversation_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("agent_conversations.id", ondelete="CASCADE"), nullable=True, index=True)
    message_id: Mapped[Optional[int]] = mapped_column(Integer, ForeignKey("agent_messages.id", ondelete="CASCADE"), nullable=True)
    status: Mapped[str] = mapped_column(String, default="pending")  # 'pending', 'running', 'completed', 'failed', 'timeout'
    tasks: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)  # Array of {agent_type, action, params}
    results: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB, nullable=True)  # Array of {agent_type, success, data, error}
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    completed_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)


class BriefDeliverySchedule(Base):
    """Brief delivery schedules for proactive push."""

    __tablename__ = "brief_delivery_schedules"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    channel: Mapped[str] = mapped_column(String, nullable=False)  # 'whatsapp', 'sms', 'web'
    delivery_time: Mapped[str] = mapped_column(String, nullable=False)  # 'HH:MM' format
    timezone: Mapped[str] = mapped_column(String, nullable=False, default="America/New_York")
    brief_format: Mapped[str] = mapped_column(String, default="summary")  # 'headline', 'summary', 'full'
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    last_delivered_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    last_delivery_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    # Relationships
    user: Mapped["User"] = relationship("User", back_populates="delivery_schedules")

    __table_args__ = (
        UniqueConstraint("user_id", "channel", name="brief_delivery_schedules_user_channel_unique"),
    )
