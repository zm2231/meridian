"""Email Agent - Uses Composio Gmail tools."""

import logging
from typing import Any, Optional

from ..base import BaseExecutionAgent, ExecutionTask
from ...composio.tools import get_tools_for_agent

logger = logging.getLogger(__name__)


class EmailAgent(BaseExecutionAgent):
    """
    Specialist agent for email operations via Composio Gmail integration.

    Supported actions:
    - fetch_recent_emails: Get recent unread/important emails
    - search_emails: Search emails by query
    - read_email: Get full content of a specific email
    - compose_email: Draft or send an email
    - get_contacts: Get user's contacts

    Uses Composio's Gmail tools with LLM orchestration for
    understanding user intent and formatting responses.
    """

    agent_type = "email"
    max_tool_iterations = 5

    SYSTEM_PROMPT_TEMPLATE = """You are an email management specialist.

Your capabilities:
- Fetch and read emails
- Search for specific emails
- Compose and send emails
- Manage email drafts

Current task: {action}

When fetching emails:
- Prioritize unread and important messages
- Summarize email content concisely
- Highlight action items and deadlines
- Group emails by sender or topic when appropriate

When composing emails:
- Match the appropriate tone (professional, casual, etc.)
- Be clear and concise
- Include all necessary information
- Suggest a subject line if not provided

Always structure your response as JSON with:
- "summary": Brief overview of what was done
- "emails": List of email objects (when applicable)
- "action_required": Boolean indicating if user action is needed
- "next_steps": Suggested follow-up actions"""

    async def get_tools(self) -> list:
        """Get Composio Gmail tools for this user."""
        if not self.entity_id:
            logger.warning("No entity_id set, cannot get Composio tools")
            return []

        return get_tools_for_agent(self.entity_id, "email")

    async def get_system_prompt(self, task: ExecutionTask) -> str:
        """Get system prompt tailored for the task."""
        return self.SYSTEM_PROMPT_TEMPLATE.format(action=task.action)

    async def _parse_response(
        self, response: Optional[str], task: ExecutionTask
    ) -> Any:
        """Parse email agent response into structured format."""
        import json

        if not response:
            return {"summary": "No response generated", "emails": []}

        try:
            # Try to parse as JSON
            if "```json" in response:
                json_str = response.split("```json")[1].split("```")[0]
                return json.loads(json_str.strip())
            elif response.strip().startswith("{"):
                return json.loads(response.strip())
        except json.JSONDecodeError:
            pass

        # Fall back to raw response
        return {
            "summary": response[:500],
            "raw_response": response,
        }
