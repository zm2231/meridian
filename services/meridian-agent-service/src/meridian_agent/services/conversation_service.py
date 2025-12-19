"""Conversation handler service - ties together agents and message queue."""

import logging
import uuid
from datetime import datetime
from typing import Any, Optional

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..agents import (
    BriefAgent,
    CalendarAgent,
    ConversationContext,
    EmailAgent,
    ExecutionBatchManager,
    InteractionAgentRuntime,
)
from ..db.models import AgentConversation, AgentMessage
from ..db.session import AsyncSessionLocal
from ..queue import MessageProcessor, QueueMessage

logger = logging.getLogger(__name__)


class ConversationService:
    """
    High-level service for managing conversations and agent interactions.

    Provides:
    - Sync processing for web API (immediate response)
    - Async processing via queue for messaging channels
    - Conversation history management
    - Message persistence

    This is the main entry point for handling user messages.
    """

    def __init__(self):
        """Initialize the conversation service."""
        self._runtime: Optional[InteractionAgentRuntime] = None
        self._batch_manager: Optional[ExecutionBatchManager] = None
        self._processor: Optional[MessageProcessor] = None

    def _setup_runtime(self, entity_id: str) -> InteractionAgentRuntime:
        """Set up the agent runtime with the user's entity ID."""
        # Create specialist agents with entity_id
        agents = {
            "brief": BriefAgent(entity_id=entity_id),
            "email": EmailAgent(entity_id=entity_id),
            "calendar": CalendarAgent(entity_id=entity_id),
        }

        # Create batch manager and runtime
        batch_manager = ExecutionBatchManager(agents)
        return InteractionAgentRuntime(batch_manager)

    @property
    def processor(self) -> MessageProcessor:
        """Get or create the message processor."""
        if self._processor is None:
            self._processor = MessageProcessor()
        return self._processor

    async def handle_message(
        self,
        user_id: int,
        entity_id: str,
        message: str,
        channel: str = "web",
        conversation_id: Optional[str] = None,
        metadata: Optional[dict[str, Any]] = None,
        async_mode: bool = False,
    ) -> dict[str, Any]:
        """
        Handle an incoming user message.

        Args:
            user_id: User ID
            entity_id: Composio entity ID
            message: User's message content
            channel: Channel (web, whatsapp, sms)
            conversation_id: Existing conversation ID or None for new
            metadata: Additional metadata (phone, etc.)
            async_mode: If True, queue for async processing

        Returns:
            Response dict with message_id and either response or queue status
        """
        # Get or create conversation
        conv_id = conversation_id or await self._get_or_create_conversation(
            user_id, entity_id, channel
        )

        # Save incoming message
        message_id = await self._save_message(
            conversation_id=conv_id,
            role="user",
            content=message,
            metadata=metadata,
        )

        if async_mode:
            # Queue for background processing
            return await self._queue_for_processing(
                message_id=message_id,
                user_id=user_id,
                entity_id=entity_id,
                conversation_id=conv_id,
                content=message,
                channel=channel,
                metadata=metadata or {},
            )
        else:
            # Process synchronously
            return await self._process_sync(
                message_id=message_id,
                user_id=user_id,
                entity_id=entity_id,
                conversation_id=conv_id,
                message=message,
                channel=channel,
                metadata=metadata or {},
            )

    async def _process_sync(
        self,
        message_id: str,
        user_id: int,
        entity_id: str,
        conversation_id: str,
        message: str,
        channel: str,
        metadata: dict[str, Any],
    ) -> dict[str, Any]:
        """Process a message synchronously and return response."""
        try:
            # Set up runtime
            runtime = self._setup_runtime(entity_id)

            # Build context
            context = ConversationContext(
                user_id=user_id,
                entity_id=entity_id,
                conversation_id=conversation_id,
                channel=channel,
                metadata=metadata,
            )

            # Load history
            history = await self._get_conversation_history(conversation_id)

            # Process
            result = await runtime.process_message(
                message=message,
                context=context,
                history=history,
            )

            # Save assistant response
            if result.get("success") and result.get("response"):
                await self._save_message(
                    conversation_id=conversation_id,
                    role="assistant",
                    content=result["response"],
                    metadata={
                        "intent": result.get("intent"),
                        "agents_used": result.get("agents_used"),
                        "duration_ms": result.get("duration_ms"),
                    },
                )

            return {
                "success": result.get("success", False),
                "message_id": message_id,
                "conversation_id": conversation_id,
                "response": result.get("response"),
                "intent": result.get("intent"),
                "error": result.get("error"),
            }

        except Exception as e:
            logger.error(f"Sync processing failed: {e}")
            return {
                "success": False,
                "message_id": message_id,
                "conversation_id": conversation_id,
                "error": str(e),
            }

    async def _queue_for_processing(
        self,
        message_id: str,
        user_id: int,
        entity_id: str,
        conversation_id: str,
        content: str,
        channel: str,
        metadata: dict[str, Any],
    ) -> dict[str, Any]:
        """Queue a message for async processing."""
        # Load history for context
        history = await self._get_conversation_history(conversation_id)

        queue_message = QueueMessage(
            id=message_id,
            user_id=user_id,
            entity_id=entity_id,
            channel=channel,
            content=content,
            conversation_id=conversation_id,
            metadata={
                **metadata,
                "history": history,
            },
        )

        await self.processor.enqueue(queue_message)

        return {
            "success": True,
            "message_id": message_id,
            "conversation_id": conversation_id,
            "status": "queued",
            "message": "Your message is being processed. You'll receive a response shortly.",
        }

    async def get_response(self, message_id: str) -> Optional[dict[str, Any]]:
        """
        Get the response for a queued message.

        Args:
            message_id: Message ID to check

        Returns:
            Result dict or None if not yet processed
        """
        return await self.processor.get_result(message_id)

    async def _get_or_create_conversation(
        self,
        user_id: int,
        entity_id: str,
        channel: str,
    ) -> str:
        """Get active conversation or create new one."""
        async with AsyncSessionLocal() as session:
            # Look for active conversation
            result = await session.execute(
                select(AgentConversation)
                .where(AgentConversation.user_id == user_id)
                .where(AgentConversation.channel == channel)
                .where(AgentConversation.status == "active")
                .order_by(AgentConversation.updated_at.desc())
                .limit(1)
            )
            conversation = result.scalar_one_or_none()

            if conversation:
                return conversation.conversation_id

            # Create new conversation
            conv_id = str(uuid.uuid4())
            new_conv = AgentConversation(
                conversation_id=conv_id,
                user_id=user_id,
                entity_id=entity_id,
                channel=channel,
                status="active",
            )
            session.add(new_conv)
            await session.commit()

            logger.info(f"Created new conversation {conv_id} for user {user_id}")
            return conv_id

    async def _save_message(
        self,
        conversation_id: str,
        role: str,
        content: str,
        metadata: Optional[dict[str, Any]] = None,
    ) -> str:
        """Save a message to the database."""
        message_id = str(uuid.uuid4())

        async with AsyncSessionLocal() as session:
            message = AgentMessage(
                message_id=message_id,
                conversation_id=conversation_id,
                role=role,
                content=content,
                metadata=metadata or {},
            )
            session.add(message)

            # Update conversation timestamp
            await session.execute(
                update(AgentConversation)
                .where(AgentConversation.conversation_id == conversation_id)
                .values(updated_at=datetime.utcnow())
            )

            await session.commit()

        return message_id

    async def _get_conversation_history(
        self,
        conversation_id: str,
        limit: int = 10,
    ) -> list[dict[str, Any]]:
        """Get recent messages from a conversation."""
        async with AsyncSessionLocal() as session:
            result = await session.execute(
                select(AgentMessage)
                .where(AgentMessage.conversation_id == conversation_id)
                .order_by(AgentMessage.created_at.desc())
                .limit(limit)
            )
            messages = result.scalars().all()

        # Return in chronological order
        return [
            {"role": m.role, "content": m.content}
            for m in reversed(messages)
        ]

    async def end_conversation(self, conversation_id: str) -> bool:
        """Mark a conversation as ended."""
        async with AsyncSessionLocal() as session:
            result = await session.execute(
                update(AgentConversation)
                .where(AgentConversation.conversation_id == conversation_id)
                .values(status="ended", updated_at=datetime.utcnow())
            )
            await session.commit()
            return result.rowcount > 0

    async def get_conversation_summary(
        self, conversation_id: str
    ) -> Optional[dict[str, Any]]:
        """Get a summary of a conversation."""
        async with AsyncSessionLocal() as session:
            # Get conversation
            result = await session.execute(
                select(AgentConversation)
                .where(AgentConversation.conversation_id == conversation_id)
            )
            conversation = result.scalar_one_or_none()

            if not conversation:
                return None

            # Count messages
            msg_result = await session.execute(
                select(AgentMessage)
                .where(AgentMessage.conversation_id == conversation_id)
            )
            messages = msg_result.scalars().all()

        return {
            "conversation_id": conversation_id,
            "user_id": conversation.user_id,
            "channel": conversation.channel,
            "status": conversation.status,
            "message_count": len(messages),
            "created_at": conversation.created_at.isoformat(),
            "updated_at": conversation.updated_at.isoformat() if conversation.updated_at else None,
        }
