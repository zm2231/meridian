"""Brief Agent - Connects to Trigger.dev for brief generation."""

import logging
from datetime import datetime, date
from typing import Any, Optional

import httpx

from ..base import BaseExecutionAgent, ExecutionResult, ExecutionTask
from ...config import settings

logger = logging.getLogger(__name__)


class BriefAgent(BaseExecutionAgent):
    """
    Specialist agent for brief/intelligence report generation.

    Connects to Trigger.dev to run the brief generation pipeline:
    - Fetches today's brief if available
    - Triggers new brief generation if needed
    - Returns structured brief data

    This agent doesn't use Composio tools directly - it interfaces
    with the Trigger.dev task system.
    """

    agent_type = "brief"
    max_tool_iterations = 1  # Brief agent doesn't need tool loops

    TRIGGER_DEV_API = "https://api.trigger.dev/api/v1"

    def __init__(
        self,
        entity_id: Optional[str] = None,
        model_name: str = "claude-sonnet-4-20250514",
    ):
        """Initialize the brief agent."""
        super().__init__(entity_id, model_name)
        self._http_client: Optional[httpx.AsyncClient] = None

    @property
    def http_client(self) -> httpx.AsyncClient:
        """Get or create HTTP client for Trigger.dev API."""
        if self._http_client is None:
            self._http_client = httpx.AsyncClient(
                base_url=self.TRIGGER_DEV_API,
                headers={
                    "Authorization": f"Bearer {settings.trigger_api_key}",
                    "Content-Type": "application/json",
                },
                timeout=90.0,
            )
        return self._http_client

    async def get_tools(self) -> list:
        """Brief agent doesn't use LangChain tools."""
        return []

    async def get_system_prompt(self, task: ExecutionTask) -> str:
        """Get system prompt for brief agent."""
        return """You are a brief retrieval specialist.
Your job is to fetch and present intelligence briefs to users.
Format the brief content clearly and highlight key insights."""

    async def execute(self, task: ExecutionTask) -> ExecutionResult:
        """
        Execute a brief-related task.

        Supported actions:
        - fetch_today_brief: Get today's brief
        - generate_brief: Trigger new brief generation
        - get_brief_by_date: Get brief for a specific date
        """
        started_at = datetime.utcnow()

        try:
            action = task.action
            params = task.params

            if action == "fetch_today_brief":
                result = await self._fetch_today_brief(params)
            elif action == "generate_brief":
                result = await self._generate_brief(params)
            elif action == "get_brief_by_date":
                result = await self._get_brief_by_date(params)
            else:
                result = {"error": f"Unknown action: {action}"}

            completed_at = datetime.utcnow()
            duration_ms = int((completed_at - started_at).total_seconds() * 1000)

            return ExecutionResult(
                task=task,
                success="error" not in result,
                data=result,
                error=result.get("error"),
                duration_ms=duration_ms,
                started_at=started_at,
                completed_at=completed_at,
            )

        except Exception as e:
            logger.error(f"Brief agent execution failed: {e}")
            completed_at = datetime.utcnow()
            return ExecutionResult(
                task=task,
                success=False,
                error=str(e),
                duration_ms=int((completed_at - started_at).total_seconds() * 1000),
                started_at=started_at,
                completed_at=completed_at,
            )

    async def _fetch_today_brief(self, params: dict[str, Any]) -> dict[str, Any]:
        """Fetch today's brief from the database."""
        # Query the database for today's report
        from ...db.session import AsyncSessionLocal
        from sqlalchemy import text

        today = date.today()
        slug = today.strftime("%Y-%m-%d")

        async with AsyncSessionLocal() as session:
            result = await session.execute(
                text("""
                    SELECT id, title, content, tldr, total_articles, total_sources,
                           used_articles, used_sources, created_at
                    FROM reports
                    WHERE DATE(created_at) = :today
                    ORDER BY created_at DESC
                    LIMIT 1
                """),
                {"today": today},
            )
            row = result.fetchone()

        if not row:
            return {
                "found": False,
                "message": f"No brief found for {slug}",
                "slug": slug,
            }

        return {
            "found": True,
            "report_id": row.id,
            "title": row.title,
            "tldr": row.tldr,
            "content": row.content[:2000] if row.content else None,  # Truncate for response
            "full_content_available": bool(row.content and len(row.content) > 2000),
            "total_articles": row.total_articles,
            "used_articles": row.used_articles,
            "total_sources": row.total_sources,
            "created_at": row.created_at.isoformat() if row.created_at else None,
            "slug": slug,
        }

    async def _generate_brief(self, params: dict[str, Any]) -> dict[str, Any]:
        """Trigger brief generation via Trigger.dev."""
        user_id = params.get("user_id")

        if not settings.trigger_api_key:
            return {"error": "Trigger.dev API key not configured"}

        # Trigger the task
        try:
            response = await self.http_client.post(
                "/runs",
                json={
                    "taskIdentifier": "generate-enhanced-brief",
                    "payload": {
                        "userId": user_id,
                        "includeForYouSection": True,
                        "includePersonalContext": True,
                        "enableResearch": True,
                    },
                },
            )

            if response.status_code == 200:
                data = response.json()
                return {
                    "triggered": True,
                    "run_id": data.get("id"),
                    "status": data.get("status"),
                    "message": "Brief generation started. This may take 1-2 minutes.",
                }
            else:
                return {
                    "triggered": False,
                    "error": f"Trigger.dev API error: {response.status_code}",
                }

        except httpx.HTTPError as e:
            return {
                "triggered": False,
                "error": f"HTTP error: {str(e)}",
            }

    async def _get_brief_by_date(self, params: dict[str, Any]) -> dict[str, Any]:
        """Get a brief for a specific date."""
        from ...db.session import AsyncSessionLocal
        from sqlalchemy import text

        date_str = params.get("date")
        if not date_str:
            return {"error": "Date parameter required"}

        try:
            target_date = datetime.strptime(date_str, "%Y-%m-%d").date()
        except ValueError:
            return {"error": "Invalid date format. Use YYYY-MM-DD"}

        async with AsyncSessionLocal() as session:
            result = await session.execute(
                text("""
                    SELECT id, title, content, tldr, total_articles, total_sources,
                           used_articles, used_sources, created_at
                    FROM reports
                    WHERE DATE(created_at) = :target_date
                    ORDER BY created_at DESC
                    LIMIT 1
                """),
                {"target_date": target_date},
            )
            row = result.fetchone()

        if not row:
            return {
                "found": False,
                "message": f"No brief found for {date_str}",
            }

        return {
            "found": True,
            "report_id": row.id,
            "title": row.title,
            "tldr": row.tldr,
            "content": row.content[:2000] if row.content else None,
            "total_articles": row.total_articles,
            "used_articles": row.used_articles,
            "created_at": row.created_at.isoformat() if row.created_at else None,
        }

    async def close(self) -> None:
        """Close HTTP client."""
        if self._http_client:
            await self._http_client.aclose()
            self._http_client = None
