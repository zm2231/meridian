"""User service for managing users and authentication."""

from datetime import datetime
from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db.models import User, UserProfile, ComposioEntity


class UserService:
    """Service for user management operations."""

    def __init__(self, db: AsyncSession):
        self.db = db

    async def get_by_id(self, user_id: int) -> Optional[User]:
        """Get user by ID."""
        result = await self.db.execute(
            select(User).where(User.id == user_id)
        )
        return result.scalar_one_or_none()

    async def get_by_email(self, email: str) -> Optional[User]:
        """Get user by email."""
        result = await self.db.execute(
            select(User).where(User.email == email)
        )
        return result.scalar_one_or_none()

    async def get_by_phone(self, phone_number: str) -> Optional[User]:
        """Get user by phone number."""
        result = await self.db.execute(
            select(User).where(User.phone_number == phone_number)
        )
        return result.scalar_one_or_none()

    async def get_or_create_by_phone(
        self,
        phone_number: str,
        name: Optional[str] = None,
    ) -> tuple[User, bool]:
        """
        Get existing user or create new one by phone number.

        Args:
            phone_number: E.164 format phone number
            name: Optional name (e.g., from WhatsApp profile)

        Returns:
            Tuple of (User, is_new_user)
        """
        user = await self.get_by_phone(phone_number)

        if user:
            # Update name if provided and user doesn't have one
            if name and not user.name:
                user.name = name
                user.updated_at = datetime.utcnow()
                await self.db.commit()
            return user, False

        # Create new user
        user = User(
            phone_number=phone_number,
            phone_verified_at=datetime.utcnow(),
            primary_auth_method="phone",
            auth_provider="whatsapp",
            name=name,
        )
        self.db.add(user)
        await self.db.commit()
        await self.db.refresh(user)

        # Create empty profile
        profile = UserProfile(user_id=user.id)
        self.db.add(profile)
        await self.db.commit()

        return user, True

    async def link_email(self, user_id: int, email: str) -> bool:
        """
        Link an email to an existing phone-authenticated user.

        Returns True if successful, False if email already in use.
        """
        # Check if email is already in use
        existing = await self.get_by_email(email)
        if existing and existing.id != user_id:
            return False

        user = await self.get_by_id(user_id)
        if not user:
            return False

        user.email = email
        user.updated_at = datetime.utcnow()
        await self.db.commit()

        return True

    async def link_phone(self, user_id: int, phone_number: str) -> bool:
        """
        Link a phone number to an existing email-authenticated user.

        Returns True if successful, False if phone already in use.
        """
        # Check if phone is already in use
        existing = await self.get_by_phone(phone_number)
        if existing and existing.id != user_id:
            return False

        user = await self.get_by_id(user_id)
        if not user:
            return False

        user.phone_number = phone_number
        user.phone_verified_at = datetime.utcnow()
        user.updated_at = datetime.utcnow()
        await self.db.commit()

        return True

    async def get_user_with_profile(self, user_id: int) -> Optional[dict]:
        """Get user with their profile data."""
        user = await self.get_by_id(user_id)
        if not user:
            return None

        result = await self.db.execute(
            select(UserProfile).where(UserProfile.user_id == user_id)
        )
        profile = result.scalar_one_or_none()

        return {
            "id": user.id,
            "email": user.email,
            "phone_number": user.phone_number,
            "name": user.name,
            "avatar_url": user.avatar_url,
            "primary_auth_method": user.primary_auth_method,
            "profile": {
                "work": profile.work if profile else None,
                "interests": profile.interests if profile else None,
                "geography": profile.geography if profile else None,
                "preferences": profile.preferences if profile else None,
                "current_focus": profile.current_focus if profile else None,
            } if profile else None,
        }

    async def get_composio_entity_id(self, user_id: int) -> Optional[str]:
        """Get the Composio entity ID for a user."""
        result = await self.db.execute(
            select(ComposioEntity).where(ComposioEntity.user_id == user_id)
        )
        entity = result.scalar_one_or_none()
        return entity.entity_id if entity else None
