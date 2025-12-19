"""Composio tool definitions for LangGraph agents."""

from enum import Enum
from typing import Optional

from composio_langchain import Action, App

from .client import get_composio_client


class SupportedApps(str, Enum):
    """Supported Composio apps for Meridian."""

    GMAIL = "GMAIL"
    GOOGLE_CALENDAR = "GOOGLECALENDAR"
    WHATSAPP = "WHATSAPP"
    # Future: TWILIO, SLACK, NOTION, etc.


# Tool actions grouped by agent type
BRIEF_AGENT_ACTIONS = []  # Brief agent doesn't use Composio tools directly

EMAIL_AGENT_ACTIONS = [
    Action.GMAIL_FETCH_EMAILS,
    Action.GMAIL_GET_EMAIL,
    Action.GMAIL_SEND_EMAIL,
    Action.GMAIL_CREATE_EMAIL_DRAFT,
    Action.GMAIL_GET_PEOPLE,
    Action.GMAIL_SEARCH_PEOPLE,
]

CALENDAR_AGENT_ACTIONS = [
    Action.GOOGLECALENDAR_FIND_EVENT,
    Action.GOOGLECALENDAR_GET_CALENDAR,
    Action.GOOGLECALENDAR_LIST_CALENDARS,
    Action.GOOGLECALENDAR_CREATE_EVENT,
    Action.GOOGLECALENDAR_DELETE_EVENT,
    Action.GOOGLECALENDAR_UPDATE_EVENT,
    Action.GOOGLECALENDAR_QUICK_ADD,
]

WHATSAPP_AGENT_ACTIONS = [
    # WhatsApp actions if using Composio WhatsApp integration
    # Otherwise, we use Twilio directly
]


def get_tools_for_agent(
    entity_id: str,
    agent_type: str,
) -> list:
    """
    Get LangChain-compatible tools for a specific agent type.

    Args:
        entity_id: User's Composio entity ID
        agent_type: Type of agent ('email', 'calendar', 'whatsapp', 'brief')

    Returns:
        List of LangChain tools
    """
    composio = get_composio_client()
    toolset = composio.get_toolset(entity_id)

    actions = {
        "email": EMAIL_AGENT_ACTIONS,
        "calendar": CALENDAR_AGENT_ACTIONS,
        "whatsapp": WHATSAPP_AGENT_ACTIONS,
        "brief": BRIEF_AGENT_ACTIONS,
    }.get(agent_type, [])

    if not actions:
        return []

    return toolset.get_tools(actions=actions)


def get_all_tools(entity_id: str) -> list:
    """
    Get all available tools for a user (for InteractionAgent).

    Args:
        entity_id: User's Composio entity ID

    Returns:
        List of all available LangChain tools
    """
    composio = get_composio_client()
    toolset = composio.get_toolset(entity_id)

    all_actions = (
        EMAIL_AGENT_ACTIONS +
        CALENDAR_AGENT_ACTIONS +
        WHATSAPP_AGENT_ACTIONS
    )

    if not all_actions:
        return []

    return toolset.get_tools(actions=all_actions)
