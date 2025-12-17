import { getDb } from "./db";
import {
  $users,
  $user_profiles,
  eq,
  type UserWorkProfile,
  type UserInterestsProfile,
  type UserGeographyProfile,
  type UserPreferencesProfile,
  type UserCurrentFocusProfile,
} from "@meridian/database";
import type { UserProfile } from "./types/userProfile";

/**
 * Fetches a user profile from the database and transforms it to the UserProfile type.
 * Returns null if the user or profile doesn't exist.
 */
export async function getUserProfile(userId: number): Promise<UserProfile | null> {
  const db = getDb();

  const profile = await db.query.$user_profiles.findFirst({
    where: eq($user_profiles.user_id, userId),
  });

  if (!profile) {
    return null;
  }

  // Transform database profile to UserProfile type
  return {
    work: profile.work as UserWorkProfile | undefined,
    interests: profile.interests as UserInterestsProfile | undefined,
    geography: profile.geography as UserGeographyProfile | undefined,
    preferences: profile.preferences as UserPreferencesProfile | undefined,
    currentFocus: profile.current_focus as UserCurrentFocusProfile | undefined,
  };
}

/**
 * Fetches a user by ID.
 */
export async function getUser(userId: number) {
  const db = getDb();

  return db.query.$users.findFirst({
    where: eq($users.id, userId),
  });
}

/**
 * Fetches a user by email.
 */
export async function getUserByEmail(email: string) {
  const db = getDb();

  return db.query.$users.findFirst({
    where: eq($users.email, email),
  });
}
