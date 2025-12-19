"""Messaging service for WhatsApp/Twilio integration."""

import logging
from typing import Optional

from twilio.rest import Client as TwilioClient
from twilio.base.exceptions import TwilioRestException

from ..config import settings

logger = logging.getLogger(__name__)


class MessagingService:
    """
    Service for sending messages via WhatsApp/Twilio.

    Supports:
    - WhatsApp messaging (via Twilio WhatsApp API)
    - SMS fallback (via Twilio SMS API)
    """

    def __init__(self):
        self._client: Optional[TwilioClient] = None

    @property
    def client(self) -> TwilioClient:
        """Get or create Twilio client."""
        if self._client is None:
            if not settings.twilio_account_sid or not settings.twilio_auth_token:
                raise ValueError("Twilio credentials not configured")
            self._client = TwilioClient(
                settings.twilio_account_sid,
                settings.twilio_auth_token,
            )
        return self._client

    async def send_whatsapp(
        self,
        to_phone: str,
        message: str,
    ) -> dict:
        """
        Send a WhatsApp message.

        Args:
            to_phone: Recipient phone number (E.164 format)
            message: Message content

        Returns:
            Dict with message SID and status, or error information

        Raises:
            ValueError: If TWILIO_WHATSAPP_NUMBER is not configured
        """
        if not settings.twilio_whatsapp_number:
            raise ValueError("TWILIO_WHATSAPP_NUMBER not configured")

        # Normalize phone numbers
        from_whatsapp = f"whatsapp:{settings.twilio_whatsapp_number}"
        to_whatsapp = f"whatsapp:{to_phone}"

        try:
            result = self.client.messages.create(
                body=message,
                from_=from_whatsapp,
                to=to_whatsapp,
            )

            logger.info(f"WhatsApp message sent successfully to {to_phone}: {result.sid}")
            return {
                "success": True,
                "message_sid": result.sid,
                "status": result.status,
            }
        except TwilioRestException as e:
            logger.error(f"Twilio API error sending WhatsApp to {to_phone}: {e.code} - {e.msg}")
            return {
                "success": False,
                "error": f"Twilio error: {e.msg}",
                "error_code": e.code,
            }
        except Exception as e:
            logger.error(f"Unexpected error sending WhatsApp to {to_phone}: {str(e)}")
            return {
                "success": False,
                "error": str(e),
            }

    async def send_sms(
        self,
        to_phone: str,
        message: str,
    ) -> dict:
        """
        Send an SMS message.

        Note: Currently uses TWILIO_WHATSAPP_NUMBER as the SMS sender.
        For production, consider adding a separate TWILIO_SMS_NUMBER config
        if you need different numbers for SMS vs WhatsApp.

        Args:
            to_phone: Recipient phone number (E.164 format)
            message: Message content

        Returns:
            Dict with message SID and status, or error information

        Raises:
            ValueError: If TWILIO_WHATSAPP_NUMBER is not configured
        """
        if not settings.twilio_whatsapp_number:
            raise ValueError("TWILIO_WHATSAPP_NUMBER not configured (used for SMS sender)")

        try:
            result = self.client.messages.create(
                body=message,
                from_=settings.twilio_whatsapp_number,
                to=to_phone,
            )

            logger.info(f"SMS sent successfully to {to_phone}: {result.sid}")
            return {
                "success": True,
                "message_sid": result.sid,
                "status": result.status,
            }
        except TwilioRestException as e:
            logger.error(f"Twilio API error sending SMS to {to_phone}: {e.code} - {e.msg}")
            return {
                "success": False,
                "error": f"Twilio error: {e.msg}",
                "error_code": e.code,
            }
        except Exception as e:
            logger.error(f"Unexpected error sending SMS to {to_phone}: {str(e)}")
            return {
                "success": False,
                "error": str(e),
            }

    async def send_verification_code(
        self,
        to_phone: str,
        code: str,
    ) -> dict:
        """
        Send a verification code via WhatsApp.

        Args:
            to_phone: Recipient phone number (E.164 format)
            code: Verification code

        Returns:
            Dict with success status
        """
        message = f"Your Meridian verification code is: {code}\n\nThis code expires in 10 minutes."

        return await self.send_whatsapp(to_phone, message)
