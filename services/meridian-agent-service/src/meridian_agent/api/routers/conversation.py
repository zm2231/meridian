"""Conversation API router for agent interactions."""

from typing import Optional

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from ...db import DBSession
from ...services import ConversationService, UserService
from ..deps import CurrentUser

router = APIRouter(prefix="/conversations", tags=["conversations"])


# ============================================================
# Request/Response Models
# ============================================================


class SendMessageRequest(BaseModel):
    """Request to send a message to the agent."""

    message: str = Field(
        ...,
        description="The user's message",
        min_length=1,
        max_length=4000,
    )
    conversation_id: Optional[str] = Field(
        None,
        description="Existing conversation ID. If not provided, creates new conversation.",
    )
    channel: str = Field(
        default="web",
        description="Channel: web, whatsapp, sms",
    )
    async_mode: bool = Field(
        default=False,
        description="If true, queue for async processing instead of waiting for response",
    )


class SendMessageResponse(BaseModel):
    """Response after sending a message."""

    success: bool
    message_id: str
    conversation_id: str
    response: Optional[str] = None
    intent: Optional[str] = None
    status: Optional[str] = None  # For async mode: "queued"
    error: Optional[str] = None


class GetResponseRequest(BaseModel):
    """Request to get async response."""

    message_id: str = Field(..., description="Message ID to check")


class GetResponseResponse(BaseModel):
    """Async response status."""

    message_id: str
    status: str  # pending, completed, failed
    response: Optional[str] = None
    error: Optional[str] = None
    completed_at: Optional[str] = None


class ConversationSummary(BaseModel):
    """Conversation summary."""

    conversation_id: str
    user_id: int
    channel: str
    status: str
    message_count: int
    created_at: str
    updated_at: Optional[str] = None


# ============================================================
# Endpoints
# ============================================================


@router.post("/message", response_model=SendMessageResponse)
async def send_message(
    request: SendMessageRequest,
    current_user: CurrentUser,
    db: DBSession,
):
    """
    Send a message to the agent and get a response.

    For web clients, set async_mode=False (default) for immediate response.
    For messaging channels, set async_mode=True to queue for background processing.

    Requires JWT authentication.
    """
    user_id = current_user.user_id

    # Get user's entity_id from token or database
    entity_id = current_user.entity_id
    if not entity_id:
        user_service = UserService(db)
        entity_id = await user_service.get_composio_entity_id(user_id)

    if not entity_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="User has no Composio entity. Please complete authentication first.",
        )

    # Process message
    conversation_service = ConversationService()

    result = await conversation_service.handle_message(
        user_id=user_id,
        entity_id=entity_id,
        message=request.message,
        channel=request.channel,
        conversation_id=request.conversation_id,
        async_mode=request.async_mode,
    )

    return SendMessageResponse(**result)


@router.get("/response/{message_id}", response_model=GetResponseResponse)
async def get_message_response(
    message_id: str,
    current_user: CurrentUser,
    db: DBSession,
):
    """
    Get the response for an async-processed message.

    Poll this endpoint to get the response after sending a message
    with async_mode=True.

    Requires JWT authentication.
    """
    conversation_service = ConversationService()
    result = await conversation_service.get_response(message_id)

    if not result:
        return GetResponseResponse(
            message_id=message_id,
            status="pending",
        )

    return GetResponseResponse(
        message_id=message_id,
        status=result.get("status", "unknown"),
        response=result.get("result", {}).get("response") if result.get("result") else None,
        error=result.get("error"),
        completed_at=result.get("completed_at") or result.get("failed_at"),
    )


@router.get("/list", response_model=list[ConversationSummary])
async def list_conversations(
    current_user: CurrentUser,
    db: DBSession,
    limit: int = 10,
    status_filter: Optional[str] = None,
):
    """
    List user's recent conversations.

    Requires JWT authentication.
    """
    from sqlalchemy import select
    from ...db.models import AgentConversation

    user_id = current_user.user_id
    query = (
        select(AgentConversation)
        .where(AgentConversation.user_id == user_id)
        .order_by(AgentConversation.updated_at.desc())
        .limit(limit)
    )

    if status_filter:
        query = query.where(AgentConversation.status == status_filter)

    result = await db.execute(query)
    conversations = result.scalars().all()

    return [
        ConversationSummary(
            conversation_id=c.conversation_id,
            user_id=c.user_id,
            channel=c.channel,
            status=c.status,
            message_count=0,  # Would need a join/subquery for accurate count
            created_at=c.created_at.isoformat(),
            updated_at=c.updated_at.isoformat() if c.updated_at else None,
        )
        for c in conversations
    ]


@router.get("/{conversation_id}", response_model=ConversationSummary)
async def get_conversation(
    conversation_id: str,
    current_user: CurrentUser,
    db: DBSession,
):
    """
    Get details of a specific conversation.

    Requires JWT authentication.
    """
    conversation_service = ConversationService()
    summary = await conversation_service.get_conversation_summary(conversation_id)

    if not summary:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Conversation not found",
        )

    if summary["user_id"] != current_user.user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to view this conversation",
        )

    return ConversationSummary(**summary)


@router.post("/{conversation_id}/end")
async def end_conversation(
    conversation_id: str,
    current_user: CurrentUser,
    db: DBSession,
):
    """
    End/close a conversation.

    Requires JWT authentication.
    """
    conversation_service = ConversationService()

    # Verify ownership
    summary = await conversation_service.get_conversation_summary(conversation_id)
    if not summary:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Conversation not found",
        )

    if summary["user_id"] != current_user.user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to end this conversation",
        )

    success = await conversation_service.end_conversation(conversation_id)

    return {
        "success": success,
        "conversation_id": conversation_id,
        "status": "ended",
    }


@router.get("/{conversation_id}/messages")
async def get_conversation_messages(
    conversation_id: str,
    current_user: CurrentUser,
    db: DBSession,
    limit: int = 50,
):
    """
    Get messages from a conversation.

    Requires JWT authentication.
    """
    from sqlalchemy import select
    from ...db.models import AgentConversation, AgentMessage

    # Verify ownership
    conv_result = await db.execute(
        select(AgentConversation)
        .where(AgentConversation.conversation_id == conversation_id)
    )
    conversation = conv_result.scalar_one_or_none()

    if not conversation:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Conversation not found",
        )

    if conversation.user_id != current_user.user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not authorized to view this conversation",
        )

    # Get messages
    msg_result = await db.execute(
        select(AgentMessage)
        .where(AgentMessage.conversation_id == conversation_id)
        .order_by(AgentMessage.created_at.asc())
        .limit(limit)
    )
    messages = msg_result.scalars().all()

    return {
        "conversation_id": conversation_id,
        "messages": [
            {
                "message_id": m.message_id,
                "role": m.role,
                "content": m.content,
                "created_at": m.created_at.isoformat(),
            }
            for m in messages
        ],
    }
