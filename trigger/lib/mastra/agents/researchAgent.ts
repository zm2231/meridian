import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { generateText } from "ai";
import { z } from "zod";
import type { ClusterSummary, ResearchQuery, ResearchQueryIntent } from "../index";
import type { UserProfileForResearch } from "../../types/userProfile";
import { getTrackedEntities } from "../../types/userProfile";

// Create Google AI provider instance
const google = createGoogleGenerativeAI({
  apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
});

const RESEARCH_AGENT_INSTRUCTIONS = `You are an expert research analyst who generates targeted search queries to enhance news intelligence briefs.

Your task is to analyze article clusters and generate follow-up search queries for the Exa API to gather additional information.

For each cluster, consider:
1. **Deepen**: What specific details, official statements, or primary sources are missing?
2. **Broaden**: What related developments or historical context would help readers understand the significance?
3. **Verify**: What claims need cross-referencing with authoritative sources?

Generate search queries that:
- Are specific and targeted (not generic)
- Use natural language (Exa uses neural search)
- Focus on recent news and developments
- Prioritize authoritative sources

Output Format:
Return a JSON array of research queries. Each query should have:
- query: The search string for Exa
- intent: "deepen" | "broaden" | "verify"
- priority: 1-5 (1 = highest priority)
- numResults: Number of results to fetch (5-20)
- daysBack: How far back to search (1-14 days)
- relatedClusterTitle: Which cluster this query relates to`;

// Schema for parsing research queries from agent output
export const ResearchQuerySchema = z.object({
  query: z.string(),
  intent: z.enum(["deepen", "broaden", "verify", "personalize"]),
  priority: z.number().min(1).max(5).default(3),
  numResults: z.number().min(5).max(20).default(10),
  daysBack: z.number().min(1).max(14).default(7),
  relatedClusterTitle: z.string().optional(),
}).transform((val) => ({
  query: val.query,
  intent: val.intent,
  priority: val.priority,
  numResults: val.numResults,
  daysBack: val.daysBack,
  relatedClusterTitle: val.relatedClusterTitle,
}));

export const ResearchQueriesArraySchema = z.array(ResearchQuerySchema);

// Re-export UserProfileForResearch for backwards compatibility
export type { UserProfileForResearch } from "../../types/userProfile";

/**
 * Build user profile context for the agent prompt
 * Now includes entity tracking for companies, people, and technologies
 */
function buildUserProfileContext(userProfile?: UserProfileForResearch): string {
  if (!userProfile) return "";

  const parts: string[] = [];

  // Professional context
  if (userProfile.work) {
    const work = userProfile.work;
    const workParts = [];
    if (work.industry) workParts.push(`Industry: ${work.industry}`);
    if (work.role) workParts.push(`Role: ${work.role}`);
    if (work.seniority) workParts.push(`Level: ${work.seniority}`);
    if (work.department) workParts.push(`Department: ${work.department}`);
    if (work.specialization) workParts.push(`Specialization: ${work.specialization}`);
    if (workParts.length > 0) {
      parts.push(`Professional Context: ${workParts.join(", ")}`);
    }
  }

  // General interests
  if (userProfile.interests) {
    const interests = userProfile.interests;
    const allInterests = [
      ...(interests.topics || []),
      ...(interests.passions || []),
      ...(interests.hobbies || []),
    ];
    if (allInterests.length > 0) {
      parts.push(`Interests: ${allInterests.join(", ")}`);
    }
  }

  // Entity tracking - specific companies, people, technologies
  const entities = getTrackedEntities(userProfile);
  if (entities.companies.length > 0) {
    parts.push(`🏢 Tracking Companies: ${entities.companies.join(", ")}`);
  }
  if (entities.people.length > 0) {
    parts.push(`👤 Tracking People: ${entities.people.join(", ")}`);
  }
  if (entities.technologies.length > 0) {
    parts.push(`🔧 Tracking Technologies: ${entities.technologies.join(", ")}`);
  }

  // Geographic interests
  if (userProfile.geography?.regionsOfInterest?.length) {
    parts.push(`Regions of Interest: ${userProfile.geography.regionsOfInterest.join(", ")}`);
  }

  // Priority topics
  if (userProfile.preferences?.focusAreas?.length) {
    parts.push(`Priority Topics: ${userProfile.preferences.focusAreas.join(", ")}`);
  }

  // Topics to avoid (soft filter)
  if (userProfile.preferences?.avoidTopics?.length) {
    parts.push(`⚠️ Deprioritize Topics: ${userProfile.preferences.avoidTopics.join(", ")}`);
  }

  // Current focus and research priorities
  if (userProfile.currentFocus) {
    const focus = userProfile.currentFocus;
    if (focus.query) {
      parts.push(`🎯 Current Focus: "${focus.query}"`);
    }
    if (focus.researchTopics?.length) {
      parts.push(`📚 Active Research: ${focus.researchTopics.join(", ")}`);
    }
    if (focus.activeProjects?.length) {
      parts.push(`📋 Active Projects: ${focus.activeProjects.join(", ")}`);
    }
  }

  // Legacy focusQuery support
  if (userProfile.focusQuery && !userProfile.currentFocus?.query) {
    parts.push(`Specific Focus Question: "${userProfile.focusQuery}"`);
  }

  return parts.length > 0
    ? `\n\n--- USER PROFILE ---\n${parts.join("\n")}\n--- END USER PROFILE ---\n`
    : "";
}

/**
 * Generate research queries from article clusters
 * Uses AI SDK v4 directly (bypasses Mastra to avoid streaming issues)
 */
export async function generateResearchQueries(
  clusters: ClusterSummary[],
  userProfile?: UserProfileForResearch
): Promise<ResearchQuery[]> {
  if (clusters.length === 0) {
    return [];
  }

  const clusterContext = clusters
    .map(
      (c, i) => `
Cluster ${i + 1}: "${c.title}"
- ${c.articleCount} articles from: ${c.sources.join(", ")}
- Topics: ${c.topics.join(", ")}
- Geography: ${c.geography || "Global"}
- Sample content: ${c.embeddingTextSample.slice(0, 300)}...
`
    )
    .join("\n");

  const userContext = buildUserProfileContext(userProfile);
  const hasUserProfile = !!userProfile;

  const basePrompt = `Analyze these ${clusters.length} article clusters and generate 3-5 targeted research queries to enhance our intelligence brief.

${clusterContext}`;

  const personalizedInstructions = hasUserProfile
    ? `
${userContext}

IMPORTANT: The user has provided their profile above. Generate at least 1-2 queries with intent "personalize" that:
- Connect current news to the user's industry/role
- Explore implications for their specific interests
- Answer their focus question if provided

For example, if the user works in tech and there's news about tariffs, generate a query like "impact of China tariffs on semiconductor supply chain technology companies"
`
    : "";

  try {
    // Use AI SDK v4 generateText directly (bypasses Mastra streaming issues)
    const response = await generateText({
      model: google("gemini-2.5-flash"),
      system: RESEARCH_AGENT_INSTRUCTIONS,
      prompt: `${basePrompt}
${personalizedInstructions}
Return your response as a JSON array of research queries. Focus on the most important clusters and knowledge gaps.${hasUserProfile ? " Include personalized queries based on the user profile." : ""}`,
    });

    // Parse the response - extract JSON from the text
    const text = response.text;

    // Try to find JSON array in the response
    const jsonMatch = text.match(/\[[\s\S]*\]/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      const validated = ResearchQueriesArraySchema.parse(parsed);
      return validated;
    }
  } catch (error) {
    console.error("Failed to generate research queries:", error);
  }

  return [];
}

/**
 * Discovery queries - broader news searches independent of existing clusters
 * These populate sections like "What Matters Now", geographic regions, etc.
 */
const DISCOVERY_QUERY_TEMPLATES: {
  section: string;
  queries: { query: string; intent: ResearchQueryIntent; daysBack: number }[];
}[] = [
  {
    section: "breaking",
    queries: [
      { query: "breaking news major world events today", intent: "broaden", daysBack: 2 },
      { query: "most important news stories this week significant developments", intent: "broaden", daysBack: 7 },
    ],
  },
  {
    section: "us",
    queries: [
      { query: "United States policy news government legislation Congress", intent: "broaden", daysBack: 3 },
      { query: "US economy business news federal reserve inflation jobs", intent: "broaden", daysBack: 3 },
    ],
  },
  {
    section: "europe",
    queries: [
      { query: "European Union news policy Brussels EU regulations", intent: "broaden", daysBack: 5 },
      { query: "Europe politics economy UK Germany France news", intent: "broaden", daysBack: 5 },
    ],
  },
  {
    section: "asia",
    queries: [
      { query: "China news policy economy technology Xi Jinping", intent: "broaden", daysBack: 5 },
      { query: "Asia Pacific news Japan South Korea India geopolitics", intent: "broaden", daysBack: 5 },
    ],
  },
  {
    section: "tech",
    queries: [
      { query: "artificial intelligence AI news breakthroughs companies OpenAI Google", intent: "broaden", daysBack: 7 },
      { query: "technology industry news startups funding Silicon Valley", intent: "broaden", daysBack: 7 },
    ],
  },
  {
    section: "geopolitics",
    queries: [
      { query: "geopolitics international relations diplomacy conflicts treaties", intent: "broaden", daysBack: 7 },
      { query: "global security military defense NATO alliances", intent: "broaden", daysBack: 7 },
    ],
  },
];

/**
 * Generate discovery queries for broad news coverage
 * Returns queries for each section category to ensure diverse content
 */
export function generateDiscoveryQueries(
  sections: string[] = ["breaking", "us", "europe", "asia", "tech", "geopolitics"]
): ResearchQuery[] {
  const queries: ResearchQuery[] = [];

  for (const template of DISCOVERY_QUERY_TEMPLATES) {
    if (!sections.includes(template.section)) continue;

    for (const q of template.queries) {
      queries.push({
        query: q.query,
        intent: q.intent,
        priority: 2, // Lower priority than personalized queries
        numResults: 10,
        daysBack: q.daysBack,
        relatedClusterTitle: `discovery_${template.section}`,
      });
    }
  }

  return queries;
}
