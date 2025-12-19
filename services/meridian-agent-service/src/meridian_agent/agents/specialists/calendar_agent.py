"""Calendar Agent - Uses Composio Google Calendar tools."""

import logging
from datetime import datetime, timedelta
from typing import Any, Optional

from ..base import BaseExecutionAgent, ExecutionTask
from ...composio.tools import get_tools_for_agent

logger = logging.getLogger(__name__)


class CalendarAgent(BaseExecutionAgent):
    """
    Specialist agent for calendar operations via Composio Google Calendar integration.

    Supported actions:
    - fetch_today_events: Get today's calendar events
    - fetch_week_events: Get this week's events
    - create_event: Create a new calendar event
    - find_free_time: Find available time slots
    - update_event: Modify an existing event
    - delete_event: Remove a calendar event

    Uses Composio's Google Calendar tools with LLM orchestration for
    natural language scheduling and event management.
    """

    agent_type = "calendar"
    max_tool_iterations = 5

    SYSTEM_PROMPT_TEMPLATE = """You are a calendar management specialist.

Your capabilities:
- View and search calendar events
- Create new events and meetings
- Update or cancel existing events
- Find available time slots
- Manage multiple calendars

Current task: {action}
Current time: {current_time}

When viewing events:
- Show events in chronological order
- Include time, title, location, and attendees
- Highlight conflicts or back-to-back meetings
- Note any all-day events

When creating events:
- Confirm all details before creating
- Check for scheduling conflicts
- Suggest alternative times if requested slot is busy
- Include timezone information

When finding free time:
- Consider working hours (9 AM - 6 PM by default)
- Account for buffer time between meetings
- Suggest multiple options when possible

Always structure your response as JSON with:
- "summary": Brief overview of what was done
- "events": List of event objects (when applicable)
- "conflicts": Any scheduling conflicts found
- "suggestions": Recommended actions or alternatives"""

    async def get_tools(self) -> list:
        """Get Composio Calendar tools for this user."""
        if not self.entity_id:
            logger.warning("No entity_id set, cannot get Composio tools")
            return []

        return get_tools_for_agent(self.entity_id, "calendar")

    async def get_system_prompt(self, task: ExecutionTask) -> str:
        """Get system prompt with current time context."""
        return self.SYSTEM_PROMPT_TEMPLATE.format(
            action=task.action,
            current_time=datetime.now().strftime("%Y-%m-%d %H:%M %Z"),
        )

    async def _parse_response(
        self, response: Optional[str], task: ExecutionTask
    ) -> Any:
        """Parse calendar agent response into structured format."""
        import json

        if not response:
            return {"summary": "No response generated", "events": []}

        try:
            # Try to parse as JSON
            if "```json" in response:
                json_str = response.split("```json")[1].split("```")[0]
                return json.loads(json_str.strip())
            elif response.strip().startswith("{"):
                return json.loads(response.strip())
        except json.JSONDecodeError:
            pass

        # Fall back to extracting events from text
        return self._extract_events_from_text(response, task)

    def _extract_events_from_text(
        self, response: str, task: ExecutionTask
    ) -> dict[str, Any]:
        """Extract event information from unstructured text."""
        events = []

        # Simple heuristic extraction - in production, use more sophisticated parsing
        lines = response.split("\n")
        for line in lines:
            line = line.strip()
            if not line:
                continue

            # Look for time patterns
            if any(
                marker in line.lower()
                for marker in ["am", "pm", ":", "today", "tomorrow"]
            ):
                events.append({"description": line})

        return {
            "summary": response[:300],
            "events": events if events else [],
            "raw_response": response,
        }
