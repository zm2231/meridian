"""Base execution agent with tool execution support."""

import logging
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Optional

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_anthropic import ChatAnthropic

from ..config import settings

logger = logging.getLogger(__name__)


@dataclass
class ExecutionTask:
    """A task to be executed by an agent."""

    agent_type: str  # 'brief', 'email', 'calendar', 'whatsapp'
    action: str  # Specific action like 'fetch_today_brief', 'read_emails'
    params: dict[str, Any] = field(default_factory=dict)
    priority: int = 0  # Higher = more important
    timeout_seconds: int = 60


@dataclass
class ExecutionResult:
    """Result from an agent execution."""

    task: ExecutionTask
    success: bool
    data: Any = None
    error: Optional[str] = None
    duration_ms: int = 0
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None

    def to_dict(self) -> dict[str, Any]:
        """Convert to dictionary for storage."""
        return {
            "agent_type": self.task.agent_type,
            "action": self.task.action,
            "success": self.success,
            "data": self.data,
            "error": self.error,
            "duration_ms": self.duration_ms,
            "tool_calls": self.tool_calls,
        }


class BaseExecutionAgent(ABC):
    """
    Abstract base class for execution agents.

    Each specialist agent (BriefAgent, EmailAgent, etc.) inherits from this
    and implements the execute() method with their specific logic.

    Execution agents:
    - Are task-focused, not conversational
    - Have access to specific tools via Composio
    - Return structured results to the InteractionAgent
    - Can run in parallel via ExecutionBatchManager
    """

    agent_type: str = "base"
    max_tool_iterations: int = 5
    default_timeout: int = 60

    def __init__(
        self,
        entity_id: Optional[str] = None,
        model_name: str = "claude-sonnet-4-20250514",
    ):
        """
        Initialize the execution agent.

        Args:
            entity_id: Composio entity ID for tool access (None for agents without Composio)
            model_name: Anthropic model to use for tool calling
        """
        self.entity_id = entity_id
        self.model_name = model_name
        self._llm: Optional[ChatAnthropic] = None
        self._tools: list = []

    @property
    def llm(self) -> ChatAnthropic:
        """Get or create the LLM client."""
        if self._llm is None:
            if not settings.anthropic_api_key:
                raise ValueError("ANTHROPIC_API_KEY is required for agent execution")
            self._llm = ChatAnthropic(
                model=self.model_name,
                api_key=settings.anthropic_api_key,
                max_tokens=4096,
            )
        return self._llm

    @abstractmethod
    async def get_tools(self) -> list:
        """
        Get the tools available to this agent.

        Returns:
            List of LangChain-compatible tools
        """
        pass

    @abstractmethod
    async def get_system_prompt(self, task: ExecutionTask) -> str:
        """
        Get the system prompt for this agent based on the task.

        Args:
            task: The execution task

        Returns:
            System prompt string
        """
        pass

    async def execute(self, task: ExecutionTask) -> ExecutionResult:
        """
        Execute a task using this agent.

        This runs an LLM loop with tool calling until the task is complete
        or max iterations are reached.

        Args:
            task: The task to execute

        Returns:
            ExecutionResult with success status and data
        """
        started_at = datetime.utcnow()
        tool_calls_log: list[dict[str, Any]] = []

        try:
            # Get tools and system prompt
            tools = await self.get_tools()
            system_prompt = await self.get_system_prompt(task)

            # Build initial messages
            messages = [
                HumanMessage(content=self._format_task_message(task))
            ]

            # Bind tools to LLM if available
            if tools:
                llm_with_tools = self.llm.bind_tools(tools)
            else:
                llm_with_tools = self.llm

            # Run tool loop
            iteration = 0
            final_response = None

            while iteration < self.max_tool_iterations:
                iteration += 1
                logger.debug(f"[{self.agent_type}] Iteration {iteration}")

                # Call LLM with system prompt
                response = await llm_with_tools.ainvoke(
                    [{"role": "system", "content": system_prompt}] + messages
                )

                # Check for tool calls
                if hasattr(response, "tool_calls") and response.tool_calls:
                    # Process tool calls
                    messages.append(response)

                    for tool_call in response.tool_calls:
                        tool_result = await self._execute_tool(
                            tool_call, tools, tool_calls_log
                        )
                        messages.append(tool_result)
                else:
                    # No tool calls, we have our final response
                    final_response = response.content
                    break

            completed_at = datetime.utcnow()
            duration_ms = int((completed_at - started_at).total_seconds() * 1000)

            # Parse the response into structured data
            result_data = await self._parse_response(final_response, task)

            return ExecutionResult(
                task=task,
                success=True,
                data=result_data,
                duration_ms=duration_ms,
                tool_calls=tool_calls_log,
                started_at=started_at,
                completed_at=completed_at,
            )

        except Exception as e:
            logger.error(f"[{self.agent_type}] Execution failed: {e}")
            completed_at = datetime.utcnow()
            duration_ms = int((completed_at - started_at).total_seconds() * 1000)

            return ExecutionResult(
                task=task,
                success=False,
                error=str(e),
                duration_ms=duration_ms,
                tool_calls=tool_calls_log,
                started_at=started_at,
                completed_at=completed_at,
            )

    async def _execute_tool(
        self,
        tool_call: dict,
        tools: list,
        tool_calls_log: list[dict[str, Any]],
    ) -> ToolMessage:
        """Execute a single tool call and return the result."""
        tool_name = tool_call["name"]
        tool_args = tool_call["args"]
        tool_id = tool_call.get("id", tool_name)

        logger.info(f"[{self.agent_type}] Executing tool: {tool_name}")

        try:
            # Find the tool
            tool = next((t for t in tools if t.name == tool_name), None)
            if not tool:
                raise ValueError(f"Tool not found: {tool_name}")

            # Execute the tool
            result = await tool.ainvoke(tool_args)

            # Log the tool call
            tool_calls_log.append({
                "tool": tool_name,
                "args": tool_args,
                "result": str(result)[:500],  # Truncate for logging
                "success": True,
            })

            return ToolMessage(content=str(result), tool_call_id=tool_id)

        except Exception as e:
            logger.error(f"[{self.agent_type}] Tool {tool_name} failed: {e}")

            tool_calls_log.append({
                "tool": tool_name,
                "args": tool_args,
                "error": str(e),
                "success": False,
            })

            return ToolMessage(
                content=f"Error executing {tool_name}: {str(e)}",
                tool_call_id=tool_id,
            )

    def _format_task_message(self, task: ExecutionTask) -> str:
        """Format the task as a message for the LLM."""
        params_str = "\n".join(f"- {k}: {v}" for k, v in task.params.items())
        return f"""Execute the following task:

Action: {task.action}

Parameters:
{params_str if params_str else "- (no parameters)"}

Complete this task and return the results."""

    async def _parse_response(
        self, response: Optional[str], task: ExecutionTask
    ) -> Any:
        """
        Parse the LLM response into structured data.

        Override this in subclasses for custom parsing.
        """
        return {"raw_response": response}
