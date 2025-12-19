"""
Meridian Agent Service - Main FastAPI application.

Conversational AI assistant with dual-agent architecture:
- InteractionAgent: Front-facing persona for user conversations
- ExecutionAgents: Specialists for briefs, email, calendar, messaging

Uses Composio for auth and service integrations.
"""

import asyncio
import logging
from contextlib import asynccontextmanager
from collections.abc import AsyncGenerator
from typing import Optional

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import settings
from .api.routers import health_router, auth_router, conversation_router, webhooks_router
from .queue.worker import QueueWorker
from .db import engine

# Configure logging
logging.basicConfig(
    level=logging.INFO if not settings.debug else logging.DEBUG,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
)
logger = logging.getLogger(__name__)

# Global worker instance for lifecycle management
_worker: Optional[QueueWorker] = None
_worker_task: Optional[asyncio.Task] = None


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """
    Application lifespan handler.

    Startup:
    - Validate configuration
    - Initialize database connections
    - Start background workers
    - Initialize schedulers

    Shutdown:
    - Close database connections
    - Stop background workers
    - Cleanup resources
    """
    global _worker, _worker_task

    # Startup
    logger.info("Starting Meridian Agent Service...")

    # Validate configuration
    try:
        settings.validate()
        logger.info("Configuration validated successfully")
    except ValueError as e:
        logger.error(f"Configuration validation failed: {e}")
        raise

    # Log configuration summary
    logger.info(f"Database: {settings.database_url.split('@')[-1] if '@' in settings.database_url else settings.database_url}")
    logger.info(f"Redis: {settings.redis_url}")
    logger.info(f"Debug mode: {settings.debug}")
    logger.info(f"Frontend URL: {settings.frontend_url}")

    # Log which features are available
    if settings.composio_api_key:
        logger.info("Composio integration: ENABLED")
    if settings.anthropic_api_key:
        logger.info("Anthropic/Claude AI: ENABLED")
    if settings.twilio_account_sid:
        logger.info("Twilio messaging: ENABLED")
    if settings.trigger_api_key:
        logger.info("Trigger.dev background jobs: ENABLED")

    # Start message queue worker in background
    _worker = QueueWorker()
    _worker_task = asyncio.create_task(_worker.start())
    logger.info("Message queue worker started")

    logger.info("Meridian Agent Service started successfully")

    yield

    # Shutdown
    logger.info("Shutting down Meridian Agent Service...")

    # Stop worker gracefully
    if _worker:
        await _worker.stop()
        logger.info("Message queue worker stopped")

    if _worker_task:
        _worker_task.cancel()
        try:
            await _worker_task
        except asyncio.CancelledError:
            pass

    # Close database connections
    await engine.dispose()
    logger.info("Database connections closed")

    logger.info("Meridian Agent Service shut down complete")


app = FastAPI(
    title="Meridian Agent Service",
    description="Conversational AI assistant with dual-agent architecture",
    version="0.1.0",
    lifespan=lifespan,
)

# Configure CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        settings.frontend_url,
        "http://localhost:3000",
        "http://localhost:3001",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Include routers
app.include_router(health_router)
app.include_router(auth_router)
app.include_router(conversation_router)
app.include_router(webhooks_router)
