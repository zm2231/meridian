"""Agent module for dual-agent architecture."""

from .base import BaseExecutionAgent, ExecutionResult, ExecutionTask
from .batch_manager import ExecutionBatchManager
from .interaction_agent import ConversationContext, InteractionAgentRuntime
from .specialists import BriefAgent, CalendarAgent, EmailAgent

__all__ = [
    # Base classes
    "BaseExecutionAgent",
    "ExecutionResult",
    "ExecutionTask",
    # Orchestration
    "ExecutionBatchManager",
    "ConversationContext",
    "InteractionAgentRuntime",
    # Specialists
    "BriefAgent",
    "EmailAgent",
    "CalendarAgent",
]
