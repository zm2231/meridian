"""Composio client wrapper for service integrations."""

from functools import lru_cache
from typing import Optional

from composio import Composio
from composio_langchain import ComposioToolSet

from ..config import settings


class ComposioClientWrapper:
    """
    Wrapper for Composio SDK providing entity and tool management.

    Composio handles:
    - OAuth for Gmail, Calendar, WhatsApp, etc.
    - Credential storage and refresh
    - Tool definitions for LangChain/LangGraph
    """

    def __init__(self, api_key: Optional[str] = None):
        self._api_key = api_key or settings.composio_api_key
        if not self._api_key:
            raise ValueError("COMPOSIO_API_KEY is required")

        self._client: Optional[Composio] = None
        self._toolset: Optional[ComposioToolSet] = None

    @property
    def client(self) -> Composio:
        """Get or create the Composio client."""
        if self._client is None:
            self._client = Composio(api_key=self._api_key)
        return self._client

    def get_toolset(self, entity_id: str) -> ComposioToolSet:
        """
        Get a ComposioToolSet for a specific entity (user).

        Args:
            entity_id: The Composio entity ID for the user

        Returns:
            ComposioToolSet configured for this entity
        """
        return ComposioToolSet(
            api_key=self._api_key,
            entity_id=entity_id,
        )

    def get_entity(self, entity_id: str):
        """
        Get or create a Composio entity for a user.

        Args:
            entity_id: Unique identifier for the entity (usually user_id based)

        Returns:
            Composio Entity object
        """
        return self.client.get_entity(id=entity_id)

    async def initiate_connection(
        self,
        entity_id: str,
        app_name: str,
        redirect_url: Optional[str] = None,
    ) -> dict:
        """
        Initiate OAuth connection for an app.

        Args:
            entity_id: The user's Composio entity ID
            app_name: App to connect (e.g., 'GMAIL', 'GOOGLECALENDAR', 'WHATSAPP')
            redirect_url: URL to redirect after OAuth completion

        Returns:
            Dict with 'redirect_url' for OAuth flow
        """
        entity = self.get_entity(entity_id)

        connection_request = entity.initiate_connection(
            app_name=app_name,
            redirect_url=redirect_url or f"{settings.frontend_url}/settings/connections",
        )

        return {
            "redirect_url": connection_request.redirectUrl,
            "connection_id": connection_request.connectedAccountId,
        }

    async def get_connection_status(self, entity_id: str, app_name: str) -> dict:
        """
        Check if a user has connected a specific app.

        Args:
            entity_id: The user's Composio entity ID
            app_name: App to check (e.g., 'GMAIL')

        Returns:
            Dict with connection status and details
        """
        try:
            entity = self.get_entity(entity_id)
            connections = entity.get_connections()

            for conn in connections:
                if conn.appName.upper() == app_name.upper():
                    return {
                        "connected": True,
                        "connection_id": conn.id,
                        "app_name": conn.appName,
                        "status": conn.status,
                    }

            return {"connected": False, "app_name": app_name}

        except Exception as e:
            return {
                "connected": False,
                "app_name": app_name,
                "error": str(e),
            }

    async def get_all_connections(self, entity_id: str) -> list[dict]:
        """
        Get all connected apps for a user.

        Args:
            entity_id: The user's Composio entity ID

        Returns:
            List of connection details
        """
        try:
            entity = self.get_entity(entity_id)
            connections = entity.get_connections()

            return [
                {
                    "connection_id": conn.id,
                    "app_name": conn.appName,
                    "status": conn.status,
                }
                for conn in connections
            ]
        except Exception:
            return []

    async def disconnect_app(self, entity_id: str, connection_id: str) -> bool:
        """
        Disconnect an app for a user.

        Args:
            entity_id: The user's Composio entity ID
            connection_id: The connection ID to disconnect

        Returns:
            True if successful
        """
        try:
            self.client.connected_accounts.delete(connection_id)
            return True
        except Exception:
            return False


@lru_cache
def get_composio_client() -> ComposioClientWrapper:
    """Get cached Composio client instance."""
    return ComposioClientWrapper()
