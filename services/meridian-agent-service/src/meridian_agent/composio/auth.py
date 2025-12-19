"""Composio-based authentication and entity management."""

import secrets
from datetime import datetime, timedelta
from typing import Optional

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from .client import get_composio_client
from ..config import settings
from ..db.models import PhoneAuth, User, ComposioEntity


class ComposioAuthManager:
    """
    Manages Composio entities and phone-based authentication.

    Flow:
    1. User provides phone number
    2. We send verification code via WhatsApp (using Twilio or Composio)
    3. User enters code
    4. We create/link user and Composio entity
    5. User can then connect services via Composio OAuth
    """

    VERIFICATION_CODE_LENGTH = 6
    VERIFICATION_EXPIRY_MINUTES = 10
    MAX_VERIFICATION_ATTEMPTS = 3

    def __init__(self, db: AsyncSession):
        self.db = db
        self.composio = get_composio_client()

    def _generate_verification_code(self) -> str:
        """Generate a random 6-digit verification code."""
        return "".join([str(secrets.randbelow(10)) for _ in range(self.VERIFICATION_CODE_LENGTH)])

    def _generate_entity_id(self, phone_number: str) -> str:
        """Generate a Composio entity ID from phone number."""
        # Use a consistent format: meridian_user_{phone}
        # Remove + from phone number for cleaner ID
        clean_phone = phone_number.replace("+", "").replace("-", "").replace(" ", "")
        return f"meridian_user_{clean_phone}"

    async def request_verification(self, phone_number: str) -> dict:
        """
        Request phone verification - generates code and stores it.

        The actual sending of the code via WhatsApp/SMS is handled
        by the caller (using Twilio or Composio WhatsApp).

        Args:
            phone_number: E.164 format phone number (e.g., +1234567890)

        Returns:
            Dict with verification_id and code (code should be sent via WhatsApp)

        Raises:
            ValueError: If phone number format is invalid
            RuntimeError: If database operation fails
        """
        try:
            # Generate verification code
            code = self._generate_verification_code()
            expires_at = datetime.utcnow() + timedelta(minutes=self.VERIFICATION_EXPIRY_MINUTES)

            # Store verification record
            verification = PhoneAuth(
                phone_number=phone_number,
                verification_code=code,
                expires_at=expires_at,
                attempts=0,
            )

            self.db.add(verification)
            await self.db.commit()
            await self.db.refresh(verification)

            return {
                "verification_id": verification.id,
                "code": code,  # Caller will send this via WhatsApp
                "expires_at": expires_at.isoformat(),
            }
        except Exception as e:
            await self.db.rollback()
            raise RuntimeError(f"Failed to create verification request: {str(e)}") from e

    async def verify_code(
        self,
        phone_number: str,
        code: str,
    ) -> dict:
        """
        Verify a phone verification code.

        Args:
            phone_number: E.164 format phone number
            code: 6-digit verification code

        Returns:
            Dict with success status and user info if verified

        Raises:
            RuntimeError: If database operation fails during user/entity creation
        """
        try:
            # Find the most recent unexpired verification for this phone
            result = await self.db.execute(
                select(PhoneAuth)
                .where(PhoneAuth.phone_number == phone_number)
                .where(PhoneAuth.verified_at.is_(None))
                .where(PhoneAuth.expires_at > datetime.utcnow())
                .order_by(PhoneAuth.created_at.desc())
                .limit(1)
            )
            verification = result.scalar_one_or_none()

            if not verification:
                return {"success": False, "error": "No pending verification found"}

            # Check attempts
            if verification.attempts >= self.MAX_VERIFICATION_ATTEMPTS:
                return {"success": False, "error": "Too many attempts"}

            # Check code
            if verification.verification_code != code:
                # Increment attempts
                verification.attempts += 1
                await self.db.commit()
                return {"success": False, "error": "Invalid code"}

            # Mark as verified
            verification.verified_at = datetime.utcnow()
            await self.db.commit()

            # Get or create user
            user = await self._get_or_create_user(phone_number)

            # Get or create Composio entity
            entity_id = await self._get_or_create_entity(user.id, phone_number)

            return {
                "success": True,
                "user_id": user.id,
                "entity_id": entity_id,
                "phone_number": phone_number,
                "is_new_user": user.created_at == user.updated_at,  # Rough check
            }
        except Exception as e:
            await self.db.rollback()
            raise RuntimeError(f"Failed to verify code: {str(e)}") from e

    async def _get_or_create_user(self, phone_number: str):
        """
        Get existing user by phone or create new one.

        Args:
            phone_number: E.164 format phone number

        Returns:
            User: The existing or newly created user

        Raises:
            RuntimeError: If database operation fails
        """
        try:
            # Check if user exists
            result = await self.db.execute(
                select(User).where(User.phone_number == phone_number)
            )
            user = result.scalar_one_or_none()

            if user:
                # Update verification timestamp
                user.phone_verified_at = datetime.utcnow()
                user.updated_at = datetime.utcnow()
                await self.db.commit()
                return user

            # Create new user
            user = User(
                phone_number=phone_number,
                phone_verified_at=datetime.utcnow(),
                primary_auth_method="phone",
                auth_provider="whatsapp",
            )
            self.db.add(user)
            await self.db.commit()
            await self.db.refresh(user)

            return user
        except Exception as e:
            await self.db.rollback()
            raise RuntimeError(f"Failed to get or create user: {str(e)}") from e

    async def _get_or_create_entity(self, user_id: int, phone_number: str) -> str:
        """
        Get existing Composio entity or create new one.

        Args:
            user_id: Database user ID
            phone_number: E.164 format phone number for entity ID generation

        Returns:
            str: Composio entity ID

        Raises:
            RuntimeError: If database or Composio API operation fails
        """
        try:
            # Check if entity exists
            result = await self.db.execute(
                select(ComposioEntity).where(ComposioEntity.user_id == user_id)
            )
            entity_record = result.scalar_one_or_none()

            if entity_record:
                return entity_record.entity_id

            # Generate entity ID and create in Composio
            entity_id = self._generate_entity_id(phone_number)

            # Create entity in Composio (this is idempotent)
            self.composio.get_entity(entity_id)

            # Store in database
            entity_record = ComposioEntity(
                user_id=user_id,
                entity_id=entity_id,
            )
            self.db.add(entity_record)
            await self.db.commit()

            return entity_id
        except Exception as e:
            await self.db.rollback()
            raise RuntimeError(f"Failed to get or create entity: {str(e)}") from e

    async def get_user_entity_id(self, user_id: int) -> Optional[str]:
        """
        Get the Composio entity ID for a user.

        Args:
            user_id: Database user ID

        Returns:
            Optional[str]: Entity ID if found, None otherwise

        Raises:
            RuntimeError: If database query fails
        """
        try:
            result = await self.db.execute(
                select(ComposioEntity).where(ComposioEntity.user_id == user_id)
            )
            entity_record = result.scalar_one_or_none()

            return entity_record.entity_id if entity_record else None
        except Exception as e:
            raise RuntimeError(f"Failed to get user entity ID: {str(e)}") from e
