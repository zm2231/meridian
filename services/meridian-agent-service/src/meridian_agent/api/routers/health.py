"""Health check endpoints for service monitoring."""

import redis.asyncio as redis

from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import text

from ...config import settings
from ...db import AsyncSessionLocal

router = APIRouter(tags=["health"])


class HealthResponse(BaseModel):
    """Health check response model."""

    status: str
    service: str
    version: str


class ReadinessResponse(BaseModel):
    """Readiness check response model."""

    status: str
    database: str
    redis: str


@router.get("/", response_model=HealthResponse)
async def root():
    """Root endpoint - basic health check."""
    return HealthResponse(
        status="ok",
        service="Meridian Agent Service",
        version="0.1.0",
    )


@router.get("/health", response_model=HealthResponse)
async def health_check():
    """Health check endpoint for load balancers."""
    return HealthResponse(
        status="ok",
        service="Meridian Agent Service",
        version="0.1.0",
    )


@router.get("/ping")
async def ping():
    """Simple ping endpoint."""
    return {"pong": True}


@router.get("/ready", response_model=ReadinessResponse)
async def readiness_check():
    """
    Readiness check - verifies all dependencies are available.

    Checks:
    - Database connectivity
    - Redis connectivity
    """
    db_status = "unknown"
    redis_status = "unknown"

    # Check database
    try:
        async with AsyncSessionLocal() as session:
            result = await session.execute(text("SELECT 1"))
            if result.scalar() == 1:
                db_status = "ok"
    except Exception as e:
        db_status = f"error: {str(e)}"

    # Check Redis
    try:
        redis_client = redis.from_url(
            settings.redis_url,
            encoding="utf-8",
            decode_responses=True,
        )
        pong = await redis_client.ping()
        if pong:
            redis_status = "ok"
        await redis_client.close()
    except Exception as e:
        redis_status = f"error: {str(e)}"

    # Determine overall status
    all_ok = db_status == "ok" and redis_status == "ok"
    overall_status = "ok" if all_ok else "degraded"

    return ReadinessResponse(
        status=overall_status,
        database=db_status,
        redis=redis_status,
    )
