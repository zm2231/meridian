"""Webhook handlers for external services."""

import logging
from typing import Optional
from urllib.parse import urlencode

from fastapi import APIRouter, Form, Header, HTTPException, Request, status
from fastapi.responses import Response
from twilio.request_validator import RequestValidator

from ...config import settings
from ...db import DBSession
from ...services import ConversationService, UserService

router = APIRouter(prefix="/webhooks", tags=["webhooks"])
logger = logging.getLogger(__name__)

# Cache for processed message SIDs to prevent duplicate processing
_processed_message_sids: set[str] = set()
_MAX_CACHE_SIZE = 10000


# ============================================================
# Twilio WhatsApp Webhook
# ============================================================


@router.post("/twilio/whatsapp")
async def handle_whatsapp_webhook(
    request: Request,
    db: DBSession,
    From: str = Form(...),  # WhatsApp number (e.g., whatsapp:+1234567890)
    Body: str = Form(...),  # Message content
    MessageSid: str = Form(...),
    AccountSid: str = Form(None),
    NumMedia: str = Form(default="0"),
    x_twilio_signature: Optional[str] = Header(None, alias="X-Twilio-Signature"),
):
    """
    Handle incoming WhatsApp messages from Twilio.

    Twilio sends POST requests to this endpoint when users send messages.
    The message is queued for async processing and a response is sent later.
    """
    # Verify Twilio signature
    if not await _verify_twilio_signature(request, x_twilio_signature):
        logger.warning("Invalid Twilio signature")
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid signature",
        )

    # Idempotency check - prevent duplicate processing
    if MessageSid in _processed_message_sids:
        logger.info(f"Skipping duplicate message: {MessageSid}")
        return Response(
            content="<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>",
            media_type="application/xml",
        )

    # Add to processed set (with cleanup if too large)
    if len(_processed_message_sids) >= _MAX_CACHE_SIZE:
        _processed_message_sids.clear()
    _processed_message_sids.add(MessageSid)

    # Parse phone number (remove 'whatsapp:' prefix)
    phone_number = From.replace("whatsapp:", "")

    logger.info(f"Received WhatsApp message from {phone_number}: {Body[:50]}...")

    # Find user by phone number
    user_service = UserService(db)
    user = await user_service.get_by_phone(phone_number)

    if not user:
        # Unknown user - could prompt to register
        logger.warning(f"Unknown phone number: {phone_number}")
        return _twiml_response(
            "Hi! I don't recognize this number. "
            "Please register at our website first."
        )

    # Get entity_id
    entity_id = await user_service.get_composio_entity_id(user.id)
    if not entity_id:
        return _twiml_response(
            "Your account isn't fully set up yet. "
            "Please complete setup at our website."
        )

    # Queue message for processing
    conversation_service = ConversationService()
    result = await conversation_service.handle_message(
        user_id=user.id,
        entity_id=entity_id,
        message=Body,
        channel="whatsapp",
        metadata={
            "phone_number": phone_number,
            "message_sid": MessageSid,
            "num_media": int(NumMedia),
        },
        async_mode=True,  # Always async for WhatsApp
    )

    logger.info(f"Queued message {result['message_id']} for processing")

    # Return empty TwiML - response will be sent via Twilio API
    return Response(
        content="<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>",
        media_type="application/xml",
    )


@router.post("/twilio/sms")
async def handle_sms_webhook(
    request: Request,
    db: DBSession,
    From: str = Form(...),
    Body: str = Form(...),
    MessageSid: str = Form(...),
    x_twilio_signature: Optional[str] = Header(None, alias="X-Twilio-Signature"),
):
    """
    Handle incoming SMS messages from Twilio.

    Similar to WhatsApp but for SMS channel.
    """
    # Verify Twilio signature
    if not await _verify_twilio_signature(request, x_twilio_signature):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid signature",
        )

    # Idempotency check
    if MessageSid in _processed_message_sids:
        logger.info(f"Skipping duplicate SMS: {MessageSid}")
        return Response(
            content="<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>",
            media_type="application/xml",
        )

    if len(_processed_message_sids) >= _MAX_CACHE_SIZE:
        _processed_message_sids.clear()
    _processed_message_sids.add(MessageSid)

    phone_number = From

    logger.info(f"Received SMS from {phone_number}: {Body[:50]}...")

    # Find user
    user_service = UserService(db)
    user = await user_service.get_by_phone(phone_number)

    if not user:
        return _twiml_response(
            "Unknown number. Please register first."
        )

    entity_id = await user_service.get_composio_entity_id(user.id)
    if not entity_id:
        return _twiml_response("Please complete account setup.")

    # Queue for processing
    conversation_service = ConversationService()
    await conversation_service.handle_message(
        user_id=user.id,
        entity_id=entity_id,
        message=Body,
        channel="sms",
        metadata={
            "phone_number": phone_number,
            "message_sid": MessageSid,
        },
        async_mode=True,
    )

    # Empty response - will reply via API
    return Response(
        content="<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>",
        media_type="application/xml",
    )


@router.post("/twilio/status")
async def handle_status_callback(
    request: Request,
    MessageSid: str = Form(...),
    MessageStatus: str = Form(...),
    To: str = Form(None),
    ErrorCode: str = Form(None),
):
    """
    Handle Twilio message status callbacks.

    Called when message delivery status changes (sent, delivered, failed, etc.)
    """
    logger.info(
        f"Message {MessageSid} status: {MessageStatus}"
        + (f" (error: {ErrorCode})" if ErrorCode else "")
    )

    # TODO: Update message status in database
    # TODO: Handle failed messages

    return {"status": "received"}


# ============================================================
# Helpers
# ============================================================


async def _verify_twilio_signature(request: Request, signature: str) -> bool:
    """
    Verify Twilio request signature.

    Twilio signs requests using HMAC-SHA1 with your auth token.
    This validates that requests actually came from Twilio.

    See: https://www.twilio.com/docs/usage/security#validating-requests
    """
    if not settings.twilio_auth_token:
        logger.warning("Twilio auth token not configured, skipping signature verification")
        return True

    if not signature:
        logger.warning("Missing X-Twilio-Signature header")
        return False

    try:
        validator = RequestValidator(settings.twilio_auth_token)

        # Get the full URL used for signature calculation
        url = str(request.url)

        # Get form data as dict for validation
        form_data = await request.form()
        params = {key: form_data[key] for key in form_data}

        # Validate the request
        is_valid = validator.validate(url, params, signature)

        if not is_valid:
            logger.warning(f"Invalid Twilio signature for URL: {url}")

        return is_valid

    except Exception as e:
        logger.error(f"Error verifying Twilio signature: {e}")
        return False


def _twiml_response(message: str) -> Response:
    """Create a TwiML response with a message."""
    twiml = f"""<?xml version="1.0" encoding="UTF-8"?>
<Response>
    <Message>{message}</Message>
</Response>"""
    return Response(content=twiml, media_type="application/xml")
