"""Queue worker for processing messages asynchronously."""

import asyncio
import logging
import signal
from typing import Callable, Optional

from .processor import MessageProcessor, QueueMessage
from ..agents import (
    BriefAgent,
    CalendarAgent,
    ConversationContext,
    EmailAgent,
    ExecutionBatchManager,
    InteractionAgentRuntime,
)

logger = logging.getLogger(__name__)


class QueueWorker:
    """
    Background worker for processing queued messages.

    Runs continuously, polling the Redis queue for new messages
    and processing them through the InteractionAgentRuntime.

    Based on the open-poke worker pattern:
    - Single worker per process (can scale horizontally)
    - Graceful shutdown on SIGTERM/SIGINT
    - Exponential backoff on errors
    - Health reporting
    """

    def __init__(
        self,
        processor: Optional[MessageProcessor] = None,
        on_response: Optional[Callable[[str, str, str], None]] = None,
    ):
        """
        Initialize the queue worker.

        Args:
            processor: Message processor instance
            on_response: Callback when response is ready (user_id, channel, response)
        """
        self.processor = processor or MessageProcessor()
        self.on_response = on_response
        self._running = False
        self._runtime: Optional[InteractionAgentRuntime] = None
        self._batch_manager: Optional[ExecutionBatchManager] = None

    def _setup_agents(self) -> InteractionAgentRuntime:
        """Set up the agent runtime with all specialists."""
        if self._runtime:
            return self._runtime

        # Create specialist agents (entity_id will be set per-message)
        agents = {
            "brief": BriefAgent(),
            "email": EmailAgent(),
            "calendar": CalendarAgent(),
        }

        # Create batch manager
        self._batch_manager = ExecutionBatchManager(agents)

        # Create interaction runtime
        self._runtime = InteractionAgentRuntime(self._batch_manager)

        return self._runtime

    async def start(self) -> None:
        """Start the worker loop."""
        logger.info("Starting queue worker...")
        self._running = True

        # Set up signal handlers
        loop = asyncio.get_event_loop()
        for sig in (signal.SIGTERM, signal.SIGINT):
            loop.add_signal_handler(sig, self._shutdown)

        # Set up agents
        runtime = self._setup_agents()

        # Worker loop
        backoff = 1
        max_backoff = 60

        while self._running:
            try:
                message = await self.processor.dequeue(timeout=5)

                if message:
                    backoff = 1  # Reset backoff on successful dequeue
                    await self._process_message(message, runtime)
                else:
                    # No message, continue polling
                    continue

            except Exception as e:
                logger.error(f"Worker error: {e}")
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, max_backoff)

        logger.info("Queue worker stopped")

    def _shutdown(self) -> None:
        """Handle shutdown signal."""
        logger.info("Shutdown signal received, stopping worker...")
        self._running = False

    async def _process_message(
        self,
        message: QueueMessage,
        runtime: InteractionAgentRuntime,
    ) -> None:
        """
        Process a single message through the agent runtime.

        Args:
            message: The message to process
            runtime: The interaction agent runtime
        """
        logger.info(f"Processing message {message.id} from {message.channel}")

        try:
            # Update entity_id on specialist agents
            if self._batch_manager:
                for agent in self._batch_manager.agents.values():
                    agent.entity_id = message.entity_id

            # Build conversation context
            context = ConversationContext(
                user_id=message.user_id,
                entity_id=message.entity_id,
                conversation_id=message.conversation_id,
                channel=message.channel,
                metadata=message.metadata,
            )

            # Load conversation history from metadata
            history = message.metadata.get("history", [])

            # Process through agent
            result = await runtime.process_message(
                message=message.content,
                context=context,
                history=history,
            )

            if result["success"]:
                # Mark complete
                await self.processor.complete(message, result)

                # Send response callback
                if self.on_response and result.get("response"):
                    await self._send_response(
                        user_id=str(message.user_id),
                        channel=message.channel,
                        response=result["response"],
                        metadata=message.metadata,
                    )
            else:
                # Mark failed
                await self.processor.fail(
                    message,
                    error=result.get("error", "Unknown error"),
                    retry=True,
                )

        except Exception as e:
            logger.error(f"Error processing message {message.id}: {e}")
            await self.processor.fail(message, error=str(e), retry=True)

    async def _send_response(
        self,
        user_id: str,
        channel: str,
        response: str,
        metadata: dict,
    ) -> None:
        """
        Send response back to user via appropriate channel.

        Args:
            user_id: User ID
            channel: Channel ('whatsapp', 'sms', 'web')
            response: Response text
            metadata: Original message metadata
        """
        if self.on_response:
            try:
                # Use callback if provided
                self.on_response(user_id, channel, response)
            except Exception as e:
                logger.error(f"Response callback failed: {e}")
            return

        # Default: use messaging service
        if channel in ("whatsapp", "sms"):
            from ..services.messaging_service import MessagingService

            messaging = MessagingService()
            phone = metadata.get("phone_number")

            if phone:
                if channel == "whatsapp":
                    await messaging.send_whatsapp(phone, response)
                else:
                    await messaging.send_sms(phone, response)
        else:
            # Web channel - response is stored in Redis result
            logger.debug(f"Web response for user {user_id} stored in result")

    async def stop(self) -> None:
        """Stop the worker gracefully."""
        self._running = False
        await self.processor.close()

    async def health_check(self) -> dict:
        """Return worker health status."""
        stats = await self.processor.get_queue_stats()
        return {
            "status": "healthy" if self._running else "stopped",
            "queue_stats": stats,
        }


async def run_worker() -> None:
    """Entry point for running the worker."""
    worker = QueueWorker()
    await worker.start()


if __name__ == "__main__":
    asyncio.run(run_worker())
