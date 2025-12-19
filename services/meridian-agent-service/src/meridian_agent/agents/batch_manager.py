"""Execution batch manager for parallel agent coordination."""

import asyncio
import logging
import uuid
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Callable, Optional

from .base import BaseExecutionAgent, ExecutionResult, ExecutionTask

logger = logging.getLogger(__name__)


@dataclass
class BatchExecution:
    """Tracks a batch of agent executions."""

    batch_id: str
    tasks: list[ExecutionTask]
    results: list[ExecutionResult] = field(default_factory=list)
    status: str = "pending"  # pending, running, completed, failed, timeout
    started_at: Optional[datetime] = None
    completed_at: Optional[datetime] = None
    error: Optional[str] = None


class ExecutionBatchManager:
    """
    Manages parallel execution of multiple agents.

    Based on the OpenPoke ExecutionBatchManager pattern:
    - Tracks pending executions with unique batch IDs
    - Runs agents concurrently with asyncio.gather
    - Aggregates results from all agents
    - Handles timeouts gracefully
    - Dispatches results to callback when all complete

    Usage:
        manager = ExecutionBatchManager(agents)
        batch_id = await manager.queue_batch(tasks)
        results = await manager.wait_for_batch(batch_id)
    """

    DEFAULT_TIMEOUT = 90  # seconds
    MAX_CONCURRENT = 5  # Max agents running in parallel

    def __init__(
        self,
        agents: dict[str, BaseExecutionAgent],
        on_batch_complete: Optional[Callable[[BatchExecution], None]] = None,
    ):
        """
        Initialize the batch manager.

        Args:
            agents: Dict mapping agent_type to agent instance
            on_batch_complete: Optional callback when batch completes
        """
        self.agents = agents
        self.on_batch_complete = on_batch_complete
        self._pending_batches: dict[str, BatchExecution] = {}
        self._lock = asyncio.Lock()

    def register_agent(self, agent_type: str, agent: BaseExecutionAgent) -> None:
        """Register an agent for a specific type."""
        self.agents[agent_type] = agent
        logger.info(f"Registered agent: {agent_type}")

    async def queue_batch(
        self,
        tasks: list[ExecutionTask],
        timeout: Optional[int] = None,
    ) -> str:
        """
        Queue a batch of tasks for execution.

        Args:
            tasks: List of tasks to execute
            timeout: Optional timeout in seconds

        Returns:
            Batch ID for tracking
        """
        batch_id = str(uuid.uuid4())

        batch = BatchExecution(
            batch_id=batch_id,
            tasks=tasks,
            status="pending",
        )

        async with self._lock:
            self._pending_batches[batch_id] = batch

        # Start execution in background
        asyncio.create_task(
            self._execute_batch(batch_id, timeout or self.DEFAULT_TIMEOUT)
        )

        logger.info(f"Queued batch {batch_id} with {len(tasks)} tasks")
        return batch_id

    async def execute_batch(
        self,
        tasks: list[ExecutionTask],
        timeout: Optional[int] = None,
    ) -> list[ExecutionResult]:
        """
        Execute a batch of tasks and wait for results.

        This is a convenience method that queues and waits.

        Args:
            tasks: List of tasks to execute
            timeout: Optional timeout in seconds

        Returns:
            List of execution results
        """
        batch_id = await self.queue_batch(tasks, timeout)
        return await self.wait_for_batch(batch_id)

    async def wait_for_batch(
        self,
        batch_id: str,
        poll_interval: float = 0.1,
    ) -> list[ExecutionResult]:
        """
        Wait for a batch to complete and return results.

        Args:
            batch_id: Batch ID to wait for
            poll_interval: How often to check (seconds)

        Returns:
            List of execution results
        """
        while True:
            async with self._lock:
                batch = self._pending_batches.get(batch_id)

            if not batch:
                raise ValueError(f"Batch not found: {batch_id}")

            if batch.status in ("completed", "failed", "timeout"):
                return batch.results

            await asyncio.sleep(poll_interval)

    async def get_batch_status(self, batch_id: str) -> Optional[BatchExecution]:
        """Get the current status of a batch."""
        async with self._lock:
            return self._pending_batches.get(batch_id)

    async def _execute_batch(self, batch_id: str, timeout: int) -> None:
        """Execute all tasks in a batch concurrently."""
        async with self._lock:
            batch = self._pending_batches.get(batch_id)
            if not batch:
                return

            batch.status = "running"
            batch.started_at = datetime.utcnow()

        try:
            # Group tasks by priority and execute highest priority first
            sorted_tasks = sorted(batch.tasks, key=lambda t: t.priority, reverse=True)

            # Execute in batches of MAX_CONCURRENT
            all_results: list[ExecutionResult] = []

            for i in range(0, len(sorted_tasks), self.MAX_CONCURRENT):
                batch_tasks = sorted_tasks[i : i + self.MAX_CONCURRENT]

                # Create execution coroutines
                coros = [
                    self._execute_single_task(task, timeout)
                    for task in batch_tasks
                ]

                # Execute concurrently with timeout
                try:
                    results = await asyncio.wait_for(
                        asyncio.gather(*coros, return_exceptions=True),
                        timeout=timeout,
                    )
                except asyncio.TimeoutError:
                    logger.warning(f"Batch {batch_id} timed out")
                    # Create timeout results for remaining tasks
                    results = [
                        ExecutionResult(
                            task=task,
                            success=False,
                            error="Execution timed out",
                        )
                        for task in batch_tasks
                    ]

                # Process results
                for result in results:
                    if isinstance(result, Exception):
                        # Handle exception from gather
                        all_results.append(
                            ExecutionResult(
                                task=batch_tasks[0],  # Best effort
                                success=False,
                                error=str(result),
                            )
                        )
                    else:
                        all_results.append(result)

            # Update batch status
            async with self._lock:
                batch.results = all_results
                batch.status = "completed"
                batch.completed_at = datetime.utcnow()

            logger.info(
                f"Batch {batch_id} completed: "
                f"{sum(1 for r in all_results if r.success)}/{len(all_results)} successful"
            )

            # Call completion callback
            if self.on_batch_complete:
                try:
                    self.on_batch_complete(batch)
                except Exception as e:
                    logger.error(f"Batch completion callback failed: {e}")

        except Exception as e:
            logger.error(f"Batch {batch_id} failed: {e}")
            async with self._lock:
                batch.status = "failed"
                batch.error = str(e)
                batch.completed_at = datetime.utcnow()

    async def _execute_single_task(
        self,
        task: ExecutionTask,
        timeout: int,
    ) -> ExecutionResult:
        """Execute a single task using the appropriate agent."""
        agent = self.agents.get(task.agent_type)

        if not agent:
            logger.error(f"No agent registered for type: {task.agent_type}")
            return ExecutionResult(
                task=task,
                success=False,
                error=f"No agent registered for type: {task.agent_type}",
            )

        try:
            # Execute with task-specific or default timeout
            task_timeout = task.timeout_seconds or timeout
            result = await asyncio.wait_for(
                agent.execute(task),
                timeout=task_timeout,
            )
            return result

        except asyncio.TimeoutError:
            return ExecutionResult(
                task=task,
                success=False,
                error=f"Task timed out after {task_timeout}s",
            )
        except Exception as e:
            logger.error(f"Task execution failed: {e}")
            return ExecutionResult(
                task=task,
                success=False,
                error=str(e),
            )

    def format_batch_results(self, results: list[ExecutionResult]) -> str:
        """
        Format batch results for the interaction agent.

        Returns a structured summary of all agent results.
        """
        lines = []
        for result in results:
            status = "[SUCCESS]" if result.success else "[FAILED]"
            agent = result.task.agent_type
            action = result.task.action

            if result.success:
                # Truncate data for summary
                data_str = str(result.data)[:200]
                lines.append(f"{status} {agent}/{action}: {data_str}")
            else:
                lines.append(f"{status} {agent}/{action}: {result.error}")

        return "\n".join(lines)
