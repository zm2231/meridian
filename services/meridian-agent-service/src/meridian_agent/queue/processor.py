"""Redis message queue processor for async agent operations."""

import asyncio
import json
import logging
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Callable, Optional

import redis.asyncio as redis

from ..config import settings

logger = logging.getLogger(__name__)


@dataclass
class QueueMessage:
    """A message in the processing queue."""

    id: str
    user_id: int
    entity_id: str
    channel: str  # 'whatsapp', 'sms', 'web'
    content: str
    conversation_id: str
    metadata: dict[str, Any] = field(default_factory=dict)
    created_at: datetime = field(default_factory=datetime.utcnow)
    attempts: int = 0
    max_attempts: int = 3

    def to_dict(self) -> dict[str, Any]:
        """Convert to dictionary for Redis storage."""
        return {
            "id": self.id,
            "user_id": self.user_id,
            "entity_id": self.entity_id,
            "channel": self.channel,
            "content": self.content,
            "conversation_id": self.conversation_id,
            "metadata": self.metadata,
            "created_at": self.created_at.isoformat(),
            "attempts": self.attempts,
            "max_attempts": self.max_attempts,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "QueueMessage":
        """Create from dictionary."""
        return cls(
            id=data["id"],
            user_id=data["user_id"],
            entity_id=data["entity_id"],
            channel=data["channel"],
            content=data["content"],
            conversation_id=data["conversation_id"],
            metadata=data.get("metadata", {}),
            created_at=datetime.fromisoformat(data["created_at"]),
            attempts=data.get("attempts", 0),
            max_attempts=data.get("max_attempts", 3),
        )


class MessageProcessor:
    """
    Redis-backed message queue processor.

    Based on the open-poke pattern:
    - Messages are pushed to a Redis list
    - Worker pops messages and processes them
    - Failed messages are retried with backoff
    - Results are stored for async retrieval

    Queue structure:
    - meridian:messages:pending - Main message queue
    - meridian:messages:processing - Currently being processed
    - meridian:messages:failed - Failed after max retries
    - meridian:results:{message_id} - Processing results
    """

    PENDING_QUEUE = "meridian:messages:pending"
    PROCESSING_QUEUE = "meridian:messages:processing"
    FAILED_QUEUE = "meridian:messages:failed"
    RESULTS_PREFIX = "meridian:results:"
    RESULT_TTL = 3600  # 1 hour

    def __init__(self, redis_url: Optional[str] = None):
        """
        Initialize the message processor.

        Args:
            redis_url: Redis connection URL. Defaults to settings.redis_url
        """
        self.redis_url = redis_url or settings.redis_url
        self._redis: Optional[redis.Redis] = None

    @property
    async def redis_client(self) -> redis.Redis:
        """Get or create Redis client."""
        if self._redis is None:
            self._redis = redis.from_url(
                self.redis_url,
                encoding="utf-8",
                decode_responses=True,
            )
        return self._redis

    async def enqueue(self, message: QueueMessage) -> str:
        """
        Add a message to the processing queue.

        Args:
            message: The message to queue

        Returns:
            Message ID
        """
        client = await self.redis_client
        await client.lpush(self.PENDING_QUEUE, json.dumps(message.to_dict()))
        logger.info(f"Enqueued message {message.id} from {message.channel}")
        return message.id

    async def dequeue(self, timeout: int = 5) -> Optional[QueueMessage]:
        """
        Pop a message from the queue for processing.

        Uses BRPOPLPUSH for atomic move to processing queue.

        Args:
            timeout: Block timeout in seconds

        Returns:
            Message or None if queue is empty
        """
        client = await self.redis_client

        # Atomic pop from pending and push to processing
        result = await client.brpoplpush(
            self.PENDING_QUEUE,
            self.PROCESSING_QUEUE,
            timeout=timeout,
        )

        if not result:
            return None

        try:
            data = json.loads(result)
            message = QueueMessage.from_dict(data)
            message.attempts += 1
            return message
        except (json.JSONDecodeError, KeyError) as e:
            logger.error(f"Failed to parse queued message: {e}")
            return None

    async def complete(
        self,
        message: QueueMessage,
        result: dict[str, Any],
    ) -> None:
        """
        Mark a message as successfully processed.

        Args:
            message: The completed message
            result: Processing result to store
        """
        client = await self.redis_client

        # Remove from processing queue
        await client.lrem(self.PROCESSING_QUEUE, 1, json.dumps(message.to_dict()))

        # Store result
        result_key = f"{self.RESULTS_PREFIX}{message.id}"
        await client.setex(
            result_key,
            self.RESULT_TTL,
            json.dumps({
                "message_id": message.id,
                "status": "completed",
                "result": result,
                "completed_at": datetime.utcnow().isoformat(),
            }),
        )

        logger.info(f"Completed message {message.id}")

    async def fail(
        self,
        message: QueueMessage,
        error: str,
        retry: bool = True,
    ) -> None:
        """
        Mark a message as failed.

        Args:
            message: The failed message
            error: Error message
            retry: Whether to retry if under max attempts
        """
        client = await self.redis_client

        # Remove from processing queue
        message_json = json.dumps(message.to_dict())
        await client.lrem(self.PROCESSING_QUEUE, 1, message_json)

        if retry and message.attempts < message.max_attempts:
            # Re-queue for retry
            await client.lpush(self.PENDING_QUEUE, message_json)
            logger.warning(
                f"Message {message.id} failed (attempt {message.attempts}), retrying"
            )
        else:
            # Move to failed queue
            await client.lpush(self.FAILED_QUEUE, message_json)

            # Store error result
            result_key = f"{self.RESULTS_PREFIX}{message.id}"
            await client.setex(
                result_key,
                self.RESULT_TTL,
                json.dumps({
                    "message_id": message.id,
                    "status": "failed",
                    "error": error,
                    "attempts": message.attempts,
                    "failed_at": datetime.utcnow().isoformat(),
                }),
            )

            logger.error(f"Message {message.id} failed permanently: {error}")

    async def get_result(self, message_id: str) -> Optional[dict[str, Any]]:
        """
        Get the result of a processed message.

        Args:
            message_id: Message ID to look up

        Returns:
            Result dict or None if not found/processed
        """
        client = await self.redis_client
        result_key = f"{self.RESULTS_PREFIX}{message_id}"

        data = await client.get(result_key)
        if not data:
            return None

        return json.loads(data)

    async def get_queue_stats(self) -> dict[str, int]:
        """Get current queue statistics."""
        client = await self.redis_client

        pending = await client.llen(self.PENDING_QUEUE)
        processing = await client.llen(self.PROCESSING_QUEUE)
        failed = await client.llen(self.FAILED_QUEUE)

        return {
            "pending": pending,
            "processing": processing,
            "failed": failed,
        }

    async def close(self) -> None:
        """Close Redis connection."""
        if self._redis:
            await self._redis.close()
            self._redis = None
