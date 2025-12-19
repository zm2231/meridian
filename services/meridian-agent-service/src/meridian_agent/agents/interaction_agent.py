"""Interaction Agent Runtime with LangGraph orchestration.

The front-facing agent that handles user conversations and delegates
to specialist execution agents.
"""

import json
import logging
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal, Optional, TypedDict

from langchain_anthropic import ChatAnthropic
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langgraph.graph import StateGraph, END

from ..config import settings
from .base import ExecutionTask, ExecutionResult
from .batch_manager import ExecutionBatchManager

logger = logging.getLogger(__name__)


# ============================================================
# State Types
# ============================================================


class ConversationState(TypedDict):
    """State for the conversation graph."""

    # Core conversation
    messages: list[dict[str, Any]]
    user_id: int
    entity_id: str
    conversation_id: str

    # Intent analysis
    intent: Optional[str]
    required_agents: list[str]

    # Execution
    execution_tasks: list[dict[str, Any]]
    execution_results: list[dict[str, Any]]

    # Response
    final_response: Optional[str]
    needs_followup: bool


@dataclass
class ConversationContext:
    """Context for a conversation session."""

    user_id: int
    entity_id: str
    conversation_id: str
    user_name: Optional[str] = None
    user_timezone: str = "UTC"
    channel: str = "web"  # 'web', 'whatsapp', 'sms'
    metadata: dict[str, Any] = field(default_factory=dict)


# ============================================================
# Interaction Agent Runtime
# ============================================================


class InteractionAgentRuntime:
    """
    The front-facing conversational agent using LangGraph.

    Based on the open-poke dual-agent pattern:
    - Analyzes user intent
    - Delegates to specialist ExecutionAgents
    - Aggregates results into coherent responses
    - Maintains conversation context

    The InteractionAgent is the "personality" users interact with,
    while ExecutionAgents handle the actual tool operations.
    """

    # Agent types that can be delegated to
    AGENT_TYPES = ["brief", "email", "calendar", "whatsapp"]

    # Intent to agent mapping
    INTENT_AGENT_MAP = {
        "get_brief": ["brief"],
        "read_emails": ["email"],
        "send_email": ["email"],
        "check_calendar": ["calendar"],
        "schedule_meeting": ["calendar"],
        "send_message": ["whatsapp"],
        "daily_summary": ["brief", "email", "calendar"],
        "general_question": [],
    }

    def __init__(
        self,
        batch_manager: ExecutionBatchManager,
        model_name: str = "claude-sonnet-4-20250514",
    ):
        """
        Initialize the interaction agent.

        Args:
            batch_manager: Manager for parallel agent execution
            model_name: Anthropic model for conversation
        """
        self.batch_manager = batch_manager
        self.model_name = model_name
        self._llm: Optional[ChatAnthropic] = None
        self._graph: Optional[StateGraph] = None

    @property
    def llm(self) -> ChatAnthropic:
        """Get or create the LLM client."""
        if self._llm is None:
            if not settings.anthropic_api_key:
                raise ValueError("ANTHROPIC_API_KEY is required")
            self._llm = ChatAnthropic(
                model=self.model_name,
                api_key=settings.anthropic_api_key,
                max_tokens=4096,
            )
        return self._llm

    def _build_graph(self) -> StateGraph:
        """Build the LangGraph conversation flow."""
        # Define the graph
        workflow = StateGraph(ConversationState)

        # Add nodes
        workflow.add_node("analyze_intent", self._analyze_intent)
        workflow.add_node("plan_execution", self._plan_execution)
        workflow.add_node("execute_agents", self._execute_agents)
        workflow.add_node("synthesize_response", self._synthesize_response)

        # Define edges
        workflow.set_entry_point("analyze_intent")

        workflow.add_conditional_edges(
            "analyze_intent",
            self._should_execute,
            {
                "execute": "plan_execution",
                "respond": "synthesize_response",
            },
        )

        workflow.add_edge("plan_execution", "execute_agents")
        workflow.add_edge("execute_agents", "synthesize_response")
        workflow.add_edge("synthesize_response", END)

        return workflow.compile()

    @property
    def graph(self) -> StateGraph:
        """Get or build the conversation graph."""
        if self._graph is None:
            self._graph = self._build_graph()
        return self._graph

    # ============================================================
    # Graph Nodes
    # ============================================================

    async def _analyze_intent(self, state: ConversationState) -> ConversationState:
        """Analyze user intent from the conversation."""
        messages = state["messages"]
        last_message = messages[-1]["content"] if messages else ""

        # Use LLM to classify intent
        analysis_prompt = f"""Analyze the user's message and determine their intent.

User message: {last_message}

Available intents:
- get_brief: User wants their daily brief/summary
- read_emails: User wants to read or check emails
- send_email: User wants to compose/send an email
- check_calendar: User wants to see their schedule
- schedule_meeting: User wants to create a calendar event
- send_message: User wants to send a WhatsApp/SMS message
- daily_summary: User wants a comprehensive daily overview
- general_question: General conversation or question

Respond with JSON:
{{"intent": "<intent>", "confidence": <0-1>, "entities": {{}}}}
"""

        response = await self.llm.ainvoke([HumanMessage(content=analysis_prompt)])

        try:
            # Parse the response
            content = response.content
            # Extract JSON from response
            if "```json" in content:
                content = content.split("```json")[1].split("```")[0]
            elif "```" in content:
                content = content.split("```")[1].split("```")[0]

            analysis = json.loads(content.strip())
            intent = analysis.get("intent", "general_question")
        except (json.JSONDecodeError, IndexError):
            logger.warning("Failed to parse intent analysis, defaulting to general_question")
            intent = "general_question"

        # Map intent to required agents
        required_agents = self.INTENT_AGENT_MAP.get(intent, [])

        state["intent"] = intent
        state["required_agents"] = required_agents

        logger.info(f"Analyzed intent: {intent}, agents: {required_agents}")
        return state

    def _should_execute(self, state: ConversationState) -> Literal["execute", "respond"]:
        """Decide whether to execute agents or respond directly."""
        if state["required_agents"]:
            return "execute"
        return "respond"

    async def _plan_execution(self, state: ConversationState) -> ConversationState:
        """Plan which execution tasks to run."""
        intent = state["intent"]
        required_agents = state["required_agents"]
        messages = state["messages"]
        last_message = messages[-1]["content"] if messages else ""

        tasks = []

        for agent_type in required_agents:
            # Map intent + agent to specific action
            action = self._get_action_for_intent(intent, agent_type)

            task = {
                "agent_type": agent_type,
                "action": action,
                "params": {
                    "user_query": last_message,
                    "user_id": state["user_id"],
                    "entity_id": state["entity_id"],
                },
                "priority": self._get_priority(agent_type, intent),
            }
            tasks.append(task)

        state["execution_tasks"] = tasks
        logger.info(f"Planned {len(tasks)} execution tasks")
        return state

    async def _execute_agents(self, state: ConversationState) -> ConversationState:
        """Execute the planned agent tasks."""
        task_dicts = state["execution_tasks"]

        if not task_dicts:
            state["execution_results"] = []
            return state

        # Convert to ExecutionTask objects
        tasks = [
            ExecutionTask(
                agent_type=t["agent_type"],
                action=t["action"],
                params=t["params"],
                priority=t.get("priority", 0),
            )
            for t in task_dicts
        ]

        # Execute in parallel via batch manager
        results = await self.batch_manager.execute_batch(tasks)

        # Convert results to dicts for state
        state["execution_results"] = [r.to_dict() for r in results]

        logger.info(
            f"Executed {len(results)} tasks, "
            f"{sum(1 for r in results if r.success)} successful"
        )
        return state

    async def _synthesize_response(self, state: ConversationState) -> ConversationState:
        """Synthesize a final response from execution results."""
        messages = state["messages"]
        intent = state.get("intent", "general_question")
        results = state.get("execution_results", [])

        # Build context for response
        context_parts = []

        if results:
            for result in results:
                if result.get("success"):
                    context_parts.append(
                        f"[{result['agent_type']}/{result['action']}]: {result.get('data', {})}"
                    )
                else:
                    context_parts.append(
                        f"[{result['agent_type']}/{result['action']}]: Error - {result.get('error')}"
                    )

        context = "\n".join(context_parts) if context_parts else "No agent results."

        # Generate response
        system_prompt = self._get_system_prompt()

        synthesis_prompt = f"""Based on the user's message and the execution results below,
provide a helpful, conversational response.

User intent: {intent}

Execution results:
{context}

Previous conversation:
{self._format_messages(messages[:-1])}

Latest user message:
{messages[-1]['content'] if messages else ''}

Respond naturally and helpfully. If there were errors, acknowledge them gracefully
and suggest alternatives. Keep the response concise but complete."""

        response = await self.llm.ainvoke([
            SystemMessage(content=system_prompt),
            HumanMessage(content=synthesis_prompt),
        ])

        state["final_response"] = response.content
        state["needs_followup"] = self._check_needs_followup(state)

        return state

    # ============================================================
    # Public Interface
    # ============================================================

    async def process_message(
        self,
        message: str,
        context: ConversationContext,
        history: Optional[list[dict[str, Any]]] = None,
    ) -> dict[str, Any]:
        """
        Process a user message through the conversation flow.

        Args:
            message: The user's message
            context: Conversation context (user, channel, etc.)
            history: Optional conversation history

        Returns:
            Dict with response and metadata
        """
        started_at = datetime.utcnow()

        # Build initial state
        messages = history or []
        messages.append({"role": "user", "content": message})

        initial_state: ConversationState = {
            "messages": messages,
            "user_id": context.user_id,
            "entity_id": context.entity_id,
            "conversation_id": context.conversation_id,
            "intent": None,
            "required_agents": [],
            "execution_tasks": [],
            "execution_results": [],
            "final_response": None,
            "needs_followup": False,
        }

        # Run the graph
        try:
            final_state = await self.graph.ainvoke(initial_state)

            completed_at = datetime.utcnow()
            duration_ms = int((completed_at - started_at).total_seconds() * 1000)

            return {
                "success": True,
                "response": final_state["final_response"],
                "intent": final_state["intent"],
                "agents_used": final_state["required_agents"],
                "execution_results": final_state["execution_results"],
                "needs_followup": final_state["needs_followup"],
                "duration_ms": duration_ms,
            }

        except Exception as e:
            logger.error(f"Conversation processing failed: {e}")
            return {
                "success": False,
                "response": "I apologize, but I encountered an error processing your request. Please try again.",
                "error": str(e),
                "intent": None,
                "agents_used": [],
                "execution_results": [],
                "needs_followup": False,
                "duration_ms": int((datetime.utcnow() - started_at).total_seconds() * 1000),
            }

    async def process_proactive(
        self,
        context: ConversationContext,
        trigger: str = "daily_brief",
    ) -> dict[str, Any]:
        """
        Generate a proactive message (e.g., daily brief).

        Args:
            context: User context
            trigger: What triggered this proactive message

        Returns:
            Dict with response and metadata
        """
        # Create a synthetic user message based on trigger
        synthetic_messages = {
            "daily_brief": "Give me my daily brief and summary for today.",
            "morning_update": "What do I have coming up this morning?",
            "evening_recap": "How did my day go? Give me a recap.",
        }

        message = synthetic_messages.get(trigger, synthetic_messages["daily_brief"])

        return await self.process_message(
            message=message,
            context=context,
            history=[],
        )

    # ============================================================
    # Helper Methods
    # ============================================================

    def _get_system_prompt(self) -> str:
        """Get the interaction agent's system prompt."""
        return """You are Meridian, a helpful personal assistant.

Your personality:
- Warm, professional, and efficient
- Proactive in offering help
- Clear and concise in communication
- Respectful of the user's time

You help users manage their:
- Daily briefs and information summaries
- Email correspondence
- Calendar and scheduling
- Messages (WhatsApp, SMS)

When presenting information:
- Be concise but complete
- Highlight important items first
- Offer actionable suggestions
- Use natural, conversational language

If you encounter errors or can't complete a task:
- Acknowledge the issue gracefully
- Suggest alternatives when possible
- Never make up information you don't have"""

    def _get_action_for_intent(self, intent: str, agent_type: str) -> str:
        """Map intent and agent type to a specific action."""
        action_map = {
            ("get_brief", "brief"): "fetch_today_brief",
            ("daily_summary", "brief"): "fetch_today_brief",
            ("read_emails", "email"): "fetch_recent_emails",
            ("send_email", "email"): "compose_email",
            ("daily_summary", "email"): "fetch_recent_emails",
            ("check_calendar", "calendar"): "fetch_today_events",
            ("schedule_meeting", "calendar"): "create_event",
            ("daily_summary", "calendar"): "fetch_today_events",
            ("send_message", "whatsapp"): "send_message",
        }
        return action_map.get((intent, agent_type), "execute")

    def _get_priority(self, agent_type: str, intent: str) -> int:
        """Determine task priority based on agent and intent."""
        # Higher priority = executed first
        priority_map = {
            "brief": 10,
            "calendar": 8,
            "email": 5,
            "whatsapp": 3,
        }
        return priority_map.get(agent_type, 0)

    def _format_messages(self, messages: list[dict[str, Any]]) -> str:
        """Format message history for context."""
        if not messages:
            return "(no previous messages)"

        formatted = []
        for msg in messages[-5:]:  # Last 5 messages for context
            role = msg.get("role", "unknown")
            content = msg.get("content", "")[:500]  # Truncate
            formatted.append(f"{role}: {content}")

        return "\n".join(formatted)

    def _check_needs_followup(self, state: ConversationState) -> bool:
        """Check if the conversation needs follow-up."""
        # Check for partial failures
        results = state.get("execution_results", [])
        if any(not r.get("success") for r in results):
            return True

        # Check for intents that typically need confirmation
        intent = state.get("intent")
        if intent in ["send_email", "schedule_meeting", "send_message"]:
            return True

        return False
