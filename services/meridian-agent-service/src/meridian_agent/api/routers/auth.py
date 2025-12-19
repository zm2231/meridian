"""Authentication router for phone-based auth via Composio."""

from typing import Optional

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field

from ...db import DBSession
from ...composio.auth import ComposioAuthManager
from ...services.user_service import UserService
from ...services.messaging_service import MessagingService
from ...utils.jwt import create_access_token, create_refresh_token
from ..deps import CurrentUser

router = APIRouter(prefix="/auth", tags=["auth"])


# ============================================================
# Request/Response Models
# ============================================================


class PhoneAuthRequest(BaseModel):
    """Request to initiate phone authentication."""

    phone_number: str = Field(
        ...,
        description="Phone number in E.164 format (e.g., +1234567890)",
        pattern=r"^\+[1-9]\d{1,14}$",
    )


class PhoneAuthResponse(BaseModel):
    """Response after initiating phone auth."""

    success: bool
    message: str
    expires_in_seconds: int = 600  # 10 minutes


class VerifyCodeRequest(BaseModel):
    """Request to verify a phone verification code."""

    phone_number: str = Field(
        ...,
        description="Phone number in E.164 format",
        pattern=r"^\+[1-9]\d{1,14}$",
    )
    code: str = Field(
        ...,
        description="6-digit verification code",
        min_length=6,
        max_length=6,
    )


class VerifyCodeResponse(BaseModel):
    """Response after verifying a code."""

    success: bool
    user_id: Optional[int] = None
    entity_id: Optional[str] = None
    access_token: Optional[str] = None
    refresh_token: Optional[str] = None
    token_type: str = "bearer"
    is_new_user: bool = False
    error: Optional[str] = None


class UserResponse(BaseModel):
    """User information response."""

    id: int
    email: Optional[str] = None
    phone_number: Optional[str] = None
    name: Optional[str] = None
    avatar_url: Optional[str] = None
    primary_auth_method: str
    entity_id: Optional[str] = None


class ConnectionStatusResponse(BaseModel):
    """Service connection status."""

    connected: bool
    app_name: str
    connection_id: Optional[str] = None
    error: Optional[str] = None


class InitiateConnectionRequest(BaseModel):
    """Request to initiate OAuth connection."""

    app_name: str = Field(
        ...,
        description="App to connect (GMAIL, GOOGLECALENDAR, WHATSAPP)",
    )
    redirect_url: Optional[str] = Field(
        None,
        description="Optional custom redirect URL after OAuth",
    )


class InitiateConnectionResponse(BaseModel):
    """Response with OAuth redirect URL."""

    redirect_url: str
    connection_id: str


# ============================================================
# Endpoints
# ============================================================


@router.post("/phone", response_model=PhoneAuthResponse)
async def request_phone_auth(
    request: PhoneAuthRequest,
    db: DBSession,
):
    """
    Request phone verification - sends a code via WhatsApp.

    This initiates the phone-based authentication flow:
    1. Generate a 6-digit verification code
    2. Store it with expiration
    3. Send it via WhatsApp
    4. User calls /auth/verify with the code
    """
    auth_manager = ComposioAuthManager(db)
    messaging = MessagingService()

    # Generate and store verification code
    result = await auth_manager.request_verification(request.phone_number)

    # Send code via WhatsApp
    send_result = await messaging.send_verification_code(
        request.phone_number,
        result["code"],
    )

    if not send_result.get("success"):
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to send verification code: {send_result.get('error')}",
        )

    return PhoneAuthResponse(
        success=True,
        message="Verification code sent via WhatsApp",
        expires_in_seconds=600,
    )


@router.post("/verify", response_model=VerifyCodeResponse)
async def verify_phone_code(
    request: VerifyCodeRequest,
    db: DBSession,
):
    """
    Verify a phone verification code.

    If successful:
    - Creates or retrieves the user
    - Creates a Composio entity for the user
    - Returns JWT access and refresh tokens
    """
    auth_manager = ComposioAuthManager(db)

    result = await auth_manager.verify_code(
        request.phone_number,
        request.code,
    )

    if not result.get("success"):
        return VerifyCodeResponse(
            success=False,
            error=result.get("error", "Verification failed"),
        )

    # Generate JWT tokens
    user_id = result["user_id"]
    entity_id = result["entity_id"]

    access_token = create_access_token(user_id=user_id, entity_id=entity_id)
    refresh_token = create_refresh_token(user_id=user_id)

    return VerifyCodeResponse(
        success=True,
        user_id=user_id,
        entity_id=entity_id,
        access_token=access_token,
        refresh_token=refresh_token,
        is_new_user=result.get("is_new_user", False),
    )


@router.get("/me", response_model=UserResponse)
async def get_current_user_info(
    current_user: CurrentUser,
    db: DBSession,
):
    """
    Get current authenticated user information.

    Requires a valid JWT token in the Authorization header.
    """
    user_service = UserService(db)

    user = await user_service.get_by_id(current_user.user_id)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    # Use entity_id from token if available, otherwise fetch from DB
    entity_id = current_user.entity_id
    if not entity_id:
        entity_id = await user_service.get_composio_entity_id(current_user.user_id)

    return UserResponse(
        id=user.id,
        email=user.email,
        phone_number=user.phone_number,
        name=user.name,
        avatar_url=user.avatar_url,
        primary_auth_method=user.primary_auth_method,
        entity_id=entity_id,
    )


@router.get("/connections", response_model=list[ConnectionStatusResponse])
async def get_user_connections(
    current_user: CurrentUser,
    db: DBSession,
):
    """
    Get all service connections for the authenticated user.

    Requires a valid JWT token in the Authorization header.
    """
    from ...composio.client import get_composio_client

    entity_id = current_user.entity_id
    if not entity_id:
        user_service = UserService(db)
        entity_id = await user_service.get_composio_entity_id(current_user.user_id)

    if not entity_id:
        return []

    composio = get_composio_client()
    connections = await composio.get_all_connections(entity_id)

    return [
        ConnectionStatusResponse(
            connected=True,
            app_name=conn["app_name"],
            connection_id=conn["connection_id"],
        )
        for conn in connections
    ]


@router.get("/connections/{app_name}", response_model=ConnectionStatusResponse)
async def get_connection_status(
    app_name: str,
    current_user: CurrentUser,
    db: DBSession,
):
    """
    Check if the authenticated user has connected a specific app.

    Requires a valid JWT token in the Authorization header.
    """
    from ...composio.client import get_composio_client

    entity_id = current_user.entity_id
    if not entity_id:
        user_service = UserService(db)
        entity_id = await user_service.get_composio_entity_id(current_user.user_id)

    if not entity_id:
        return ConnectionStatusResponse(
            connected=False,
            app_name=app_name,
            error="No Composio entity found for user",
        )

    composio = get_composio_client()
    connection_status = await composio.get_connection_status(entity_id, app_name)

    return ConnectionStatusResponse(**connection_status)


@router.post("/connections/initiate", response_model=InitiateConnectionResponse)
async def initiate_connection(
    request: InitiateConnectionRequest,
    current_user: CurrentUser,
    db: DBSession,
):
    """
    Initiate OAuth connection for an app.

    Returns a redirect URL for the user to complete OAuth.
    Requires a valid JWT token in the Authorization header.
    """
    from ...composio.client import get_composio_client

    entity_id = current_user.entity_id
    if not entity_id:
        user_service = UserService(db)
        entity_id = await user_service.get_composio_entity_id(current_user.user_id)

    if not entity_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No Composio entity found for user",
        )

    composio = get_composio_client()
    result = await composio.initiate_connection(
        entity_id,
        request.app_name,
        request.redirect_url,
    )

    return InitiateConnectionResponse(
        redirect_url=result["redirect_url"],
        connection_id=result["connection_id"],
    )


@router.delete("/connections/{app_name}")
async def disconnect_app(
    app_name: str,
    current_user: CurrentUser,
    db: DBSession,
):
    """
    Disconnect an app for the authenticated user.

    Requires a valid JWT token in the Authorization header.
    """
    from ...composio.client import get_composio_client

    entity_id = current_user.entity_id
    if not entity_id:
        user_service = UserService(db)
        entity_id = await user_service.get_composio_entity_id(current_user.user_id)

    if not entity_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No Composio entity found for user",
        )

    composio = get_composio_client()

    # Get the connection ID first
    connection_status = await composio.get_connection_status(entity_id, app_name)
    if not connection_status.get("connected"):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"No {app_name} connection found",
        )

    success = await composio.disconnect_app(entity_id, connection_status["connection_id"])

    if not success:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to disconnect app",
        )

    return {"success": True, "message": f"Disconnected {app_name}"}
