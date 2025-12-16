/**
 * Enhanced User Profile Schema
 *
 * Unified profile type for personalization across research, brief generation,
 * and content filtering. Based on best practices from Axios, Politico, and
 * newsletter personalization research.
 */

/**
 * Company type classification for professional context
 */
export type CompanyType =
  | "Startup"
  | "SMB"
  | "Enterprise"
  | "Fortune500"
  | "Government"
  | "NonProfit"
  | "Agency"
  | "Consulting";

/**
 * Seniority levels for content depth customization
 */
export type Seniority =
  | "IC" // Individual contributor
  | "Manager"
  | "Director"
  | "VP"
  | "CSuite"
  | "Founder";

/**
 * Brief style preferences
 */
export type BriefStyle = "analytical" | "executive" | "conversational" | "technical";

/**
 * Content depth preferences
 */
export type ContentDepth = "summary" | "detailed" | "deep-dive";

/**
 * Timeframe for current focus/projects
 */
export type FocusTimeframe = "thisWeek" | "thisMonth" | "thisQuarter" | "ongoing";

/**
 * Enhanced User Profile
 *
 * Used across:
 * - Research query generation (researchAgent.ts)
 * - Brief content generation (sectionedBriefGenerator.ts)
 * - Section allocation and filtering
 */
export type UserProfile = {
  /**
   * Professional context - enhanced with company classification
   */
  work?: {
    industry?: string;
    companyType?: CompanyType;
    company?: string; // Company name (for entity tracking)
    role?: string;
    seniority?: Seniority;
    department?: string;
    specialization?: string;
  };

  /**
   * Interests - enhanced with entity tracking
   * Allows tracking specific companies, people, and technologies
   */
  interests?: {
    hobbies?: string[];
    passions?: string[];
    topics?: string[];
    // Entity tracking for targeted news
    companies?: string[]; // e.g., ["Apple", "OpenAI", "Tesla"]
    people?: string[]; // e.g., ["Sam Altman", "Elon Musk"]
    technologies?: string[]; // e.g., ["LLMs", "CRISPR", "Quantum computing"]
  };

  /**
   * Geographic preferences
   */
  geography?: {
    location?: string;
    country?: string;
    regionsOfInterest?: string[];
    localNewsRadius?: number; // km for local news relevance
  };

  /**
   * Content preferences - enhanced with filtering and diversity
   */
  preferences?: {
    briefStyle?: BriefStyle;
    depth?: ContentDepth;
    focusAreas?: string[];
    avoidTopics?: string[]; // Soft filter - deprioritize
    blockedTopics?: string[]; // Hard filter - completely exclude
    blockedSources?: string[]; // Publisher/domain blocks
    /**
     * Diversity level (0-1 scale)
     * 0 = maximum personalization (filter bubble risk)
     * 1 = maximum diversity (serendipity focus)
     * Default: 0.5 (balanced)
     */
    diversityLevel?: number;
  };

  /**
   * Current focus - enhanced with temporal tracking
   * For time-sensitive research priorities
   */
  currentFocus?: {
    query?: string; // Primary focus question
    researchTopics?: string[];
    activeProjects?: string[];
    timeframe?: FocusTimeframe;
  };

  /**
   * Legacy: Simple focus query string
   * @deprecated Use currentFocus.query instead
   */
  focusQuery?: string;
};

/**
 * Subset type for research query generation
 * Contains only fields relevant to Exa research
 */
export type UserProfileForResearch = Pick<
  UserProfile,
  "work" | "interests" | "geography" | "currentFocus" | "focusQuery"
> & {
  preferences?: Pick<UserProfile["preferences"], "focusAreas" | "avoidTopics">;
};

/**
 * Subset type for brief content generation
 * Contains fields relevant to writing style and personalization
 */
export type UserProfileForBrief = Pick<
  UserProfile,
  "work" | "interests" | "geography" | "focusQuery"
> & {
  preferences?: Pick<
    UserProfile["preferences"],
    "briefStyle" | "depth" | "focusAreas" | "avoidTopics"
  >;
};

/**
 * Helper to extract tracked entities from user profile
 * Useful for generating personalized search queries
 */
export function getTrackedEntities(profile: UserProfile): {
  companies: string[];
  people: string[];
  technologies: string[];
  topics: string[];
} {
  return {
    companies: [
      ...(profile.interests?.companies ?? []),
      ...(profile.work?.company ? [profile.work.company] : []),
    ],
    people: profile.interests?.people ?? [],
    technologies: profile.interests?.technologies ?? [],
    topics: [
      ...(profile.interests?.topics ?? []),
      ...(profile.preferences?.focusAreas ?? []),
      ...(profile.currentFocus?.researchTopics ?? []),
    ],
  };
}

/**
 * Check if a topic should be blocked
 */
export function isTopicBlocked(topic: string, profile: UserProfile): boolean {
  const blockedTopics = profile.preferences?.blockedTopics ?? [];
  const topicLower = topic.toLowerCase();
  return blockedTopics.some((blocked) => topicLower.includes(blocked.toLowerCase()));
}

/**
 * Check if a source should be blocked
 */
export function isSourceBlocked(source: string, profile: UserProfile): boolean {
  const blockedSources = profile.preferences?.blockedSources ?? [];
  const sourceLower = source.toLowerCase();
  return blockedSources.some((blocked) => sourceLower.includes(blocked.toLowerCase()));
}

/**
 * Get diversity level with default
 */
export function getDiversityLevel(profile: UserProfile): number {
  return profile.preferences?.diversityLevel ?? 0.5;
}
