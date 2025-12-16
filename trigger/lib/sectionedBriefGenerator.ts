import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { generateText } from "ai";
import { logger } from "@trigger.dev/sdk";
import type { ExaSearchResult } from "./exaClient";
import type { ResearchQuery } from "./mastra";
import type { UserProfileForBrief, UserProfile } from "./types/userProfile";
import { isSourceBlocked, isTopicBlocked } from "./types/userProfile";
import { personalizeAndRank } from "./personalization";

/**
 * Section configuration for multi-section briefs
 */
export type SectionConfig = {
  id: string;
  title: string;
  type: "what_matters" | "geographic" | "topic" | "for_you";
  filter?: {
    geography?: string[];
    topics?: string[];
    minImportance?: number;
  };
  maxArticles: number;
  priority: number;
};

export const DEFAULT_SECTIONS: SectionConfig[] = [
  {
    id: "what_matters",
    title: "What Matters Now",
    type: "what_matters",
    maxArticles: 5,
    priority: 1,
  },
  {
    id: "us",
    title: "United States",
    type: "geographic",
    filter: { geography: ["us", "united states", "america"] },
    maxArticles: 3,
    priority: 2,
  },
  {
    id: "europe",
    title: "Europe",
    type: "geographic",
    filter: { geography: ["europe", "eu", "uk", "germany", "france", "italy", "spain"] },
    maxArticles: 3,
    priority: 3,
  },
  {
    id: "asia",
    title: "Asia Pacific",
    type: "geographic",
    filter: { geography: ["asia", "china", "japan", "india", "korea", "australia"] },
    maxArticles: 3,
    priority: 4,
  },
  {
    id: "technology",
    title: "Technology & AI",
    type: "topic",
    filter: { topics: ["technology", "ai", "artificial intelligence", "software", "tech"] },
    maxArticles: 3,
    priority: 5,
  },
  {
    id: "geopolitics",
    title: "Geopolitics",
    type: "topic",
    filter: { topics: ["geopolitics", "international", "diplomacy", "defense", "military"] },
    maxArticles: 3,
    priority: 6,
  },
  {
    id: "markets",
    title: "Markets & Economics",
    type: "topic",
    filter: {
      topics: [
        "markets", "economy", "economics", "finance", "federal reserve",
        "interest rates", "inflation", "trade", "central bank", "stocks",
      ],
    },
    maxArticles: 3,
    priority: 7,
  },
];

export type ArticleForSection = {
  id: number;
  title: string;
  url: string;
  embeddingText: string;
  embedding: number[];
  publishedAt: Date | null;
  sourceName: string;
  topics?: string[];
  geography?: string;
};

export type ArticleCluster = {
  title: string;
  articles: ArticleForSection[];
  topics: string[];
  geography?: string;
  score: number; // Combined score based on size, recency, diversity
};

export type BriefSection = {
  id: string;
  title: string;
  type: SectionConfig["type"];
  content: string;
  clusters: ArticleCluster[];
  articleCount: number;
};

export type SectionedBrief = {
  title: string;
  sections: BriefSection[];
  totalArticles: number;
  totalSources: number;
  usedArticles: number;
  markdown: string;
};

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * Simple cosine similarity between two vectors
 */
function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) return 0;
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Cluster articles by embedding similarity
 */
function clusterArticles(
  articles: ArticleForSection[],
  similarityThreshold = 0.65
): ArticleCluster[] {
  const clusters: ArticleCluster[] = [];
  const used = new Set<number>();

  for (const article of articles) {
    if (used.has(article.id)) continue;

    const cluster: ArticleForSection[] = [article];
    used.add(article.id);

    for (const other of articles) {
      if (used.has(other.id)) continue;
      const similarity = cosineSimilarity(article.embedding, other.embedding);
      if (similarity >= similarityThreshold) {
        cluster.push(other);
        used.add(other.id);
      }
    }

    // Extract topics and geography from cluster
    const allTopics = cluster.flatMap((a) => a.topics ?? []);
    const topicCounts = new Map<string, number>();
    for (const t of allTopics) {
      topicCounts.set(t, (topicCounts.get(t) ?? 0) + 1);
    }
    const topTopics = Array.from(topicCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([t]) => t);

    // Determine geography
    const geographyCounts = new Map<string, number>();
    for (const a of cluster) {
      if (a.geography) {
        geographyCounts.set(a.geography, (geographyCounts.get(a.geography) ?? 0) + 1);
      }
    }
    const topGeography = Array.from(geographyCounts.entries())
      .sort((a, b) => b[1] - a[1])[0]?.[0];

    // Calculate score based on:
    // - Size (number of articles)
    // - Recency (average publish time)
    // - Source diversity (unique sources)
    const uniqueSources = new Set(cluster.map((a) => a.sourceName)).size;
    const now = Date.now();
    const avgRecency = cluster.reduce((sum, a) => {
      const pubTime = a.publishedAt?.getTime() ?? now - 24 * 60 * 60 * 1000;
      return sum + (now - pubTime);
    }, 0) / cluster.length;
    const recencyScore = Math.max(0, 1 - avgRecency / (48 * 60 * 60 * 1000)); // Decay over 48h

    const score =
      cluster.length * 0.4 + // Size weight
      recencyScore * 0.3 + // Recency weight
      uniqueSources * 0.3; // Diversity weight

    clusters.push({
      title: cluster[0].title,
      articles: cluster,
      topics: topTopics,
      geography: topGeography,
      score,
    });
  }

  return clusters.sort((a, b) => b.score - a.score);
}

/**
 * Match a cluster to a section based on its topics and geography
 * Prioritizes research clusters with "personalize" intent for "For You" sections
 * Discovery clusters are routed to their designated sections
 */
function matchClusterToSection(
  cluster: ArticleCluster,
  section: SectionConfig
): boolean {
  // Cast to access research-specific properties
  const researchCluster = cluster as ArticleCluster & {
    isResearchCluster?: boolean;
    researchIntent?: string;
    discoverySectionId?: string;
  };

  // Handle discovery clusters - they should go to their designated sections
  if (researchCluster.isResearchCluster && researchCluster.discoverySectionId) {
    const discoverySectionId = researchCluster.discoverySectionId;

    // Map discovery section IDs to our section IDs
    if (discoverySectionId === "breaking" && section.type === "what_matters") {
      return true;
    }
    if (discoverySectionId === "us" && section.id === "us") {
      return true;
    }
    if (discoverySectionId === "europe" && section.id === "europe") {
      return true;
    }
    if (discoverySectionId === "asia" && section.id === "asia") {
      return true;
    }
    if (discoverySectionId === "tech" && section.id === "technology") {
      return true;
    }
    if (discoverySectionId === "geopolitics" && section.id === "geopolitics") {
      return true;
    }
    if (discoverySectionId === "markets" && section.id === "markets") {
      return true;
    }

    // Discovery clusters should NOT match "for_you" or other sections
    return false;
  }

  // Research clusters with "personalize" intent go to "For You" sections
  if (section.type === "for_you" && researchCluster.isResearchCluster) {
    if (researchCluster.researchIntent === "personalize") {
      return true; // Always match personalize clusters to "For You"
    }
  }

  if (section.type === "what_matters") {
    // Research clusters with personalize intent should NOT go to "What Matters"
    // They're reserved for "For You" sections
    if (researchCluster.isResearchCluster && researchCluster.researchIntent === "personalize") {
      return false;
    }
    return true; // Other top clusters go to "What Matters Now"
  }

  if (section.type === "geographic" && section.filter?.geography) {
    const clusterGeo = cluster.geography?.toLowerCase() ?? "";
    return section.filter.geography.some((g) =>
      clusterGeo.includes(g.toLowerCase())
    );
  }

  // For topic and for_you sections, check both metadata topics AND article text
  if ((section.type === "topic" || section.type === "for_you") && section.filter?.topics) {
    // First check metadata topics
    const metadataMatch = cluster.topics.some((t) =>
      section.filter!.topics!.some((ft) =>
        t.toLowerCase().includes(ft.toLowerCase())
      )
    );
    if (metadataMatch) return true;

    // Fallback: search article text (title + embeddingText) for keywords
    // This handles cases where articles don't have topic metadata
    const clusterText = cluster.articles
      .map((a) => `${a.title} ${a.embeddingText}`.toLowerCase())
      .join(" ");

    return section.filter.topics.some((topic) =>
      clusterText.includes(topic.toLowerCase())
    );
  }

  return false;
}

/**
 * Allocate clusters to sections
 *
 * Priority order:
 * 1. "For You" section (priority 0) - gets clusters matching user interests
 * 2. "What Matters Now" section - gets top remaining clusters
 * 3. Other sections by priority - get remaining matching clusters
 */
function allocateClustersToSections(
  clusters: ArticleCluster[],
  sections: SectionConfig[]
): Map<string, ArticleCluster[]> {
  const allocation = new Map<string, ArticleCluster[]>();
  const usedClusters = new Set<number>();

  // Initialize allocation
  for (const section of sections) {
    allocation.set(section.id, []);
  }

  // Sort sections by priority (0 = highest priority)
  const sortedSections = [...sections].sort((a, b) => a.priority - b.priority);

  // First pass: Process "for_you" sections first (they have priority 0)
  // These get clusters that MATCH their filter, not just top clusters
  for (const section of sortedSections) {
    if (section.type !== "for_you") continue;

    const currentAllocation = allocation.get(section.id) ?? [];

    for (let i = 0; i < clusters.length; i++) {
      if (usedClusters.has(i)) continue;
      if (currentAllocation.length >= section.maxArticles) break;

      const cluster = clusters[i];
      if (matchClusterToSection(cluster, section)) {
        currentAllocation.push(cluster);
        usedClusters.add(i);
      }
    }

    allocation.set(section.id, currentAllocation);
  }

  // Second pass: "What Matters Now" gets top REMAINING clusters
  const whatMatters = sortedSections.find((s) => s.type === "what_matters");
  if (whatMatters) {
    const currentAllocation = allocation.get(whatMatters.id) ?? [];
    let added = 0;

    for (let i = 0; i < clusters.length && added < whatMatters.maxArticles; i++) {
      if (usedClusters.has(i)) continue;
      currentAllocation.push(clusters[i]);
      usedClusters.add(i);
      added++;
    }

    allocation.set(whatMatters.id, currentAllocation);
  }

  // Third pass: Allocate remaining clusters to other matching sections
  for (const section of sortedSections) {
    if (section.type === "what_matters" || section.type === "for_you") continue;

    const currentAllocation = allocation.get(section.id) ?? [];
    if (currentAllocation.length >= section.maxArticles) continue;

    for (let i = 0; i < clusters.length; i++) {
      if (usedClusters.has(i)) continue;
      if (currentAllocation.length >= section.maxArticles) break;

      const cluster = clusters[i];
      if (matchClusterToSection(cluster, section)) {
        currentAllocation.push(cluster);
        usedClusters.add(i);
      }
    }

    allocation.set(section.id, currentAllocation);
  }

  return allocation;
}

/**
 * Generate a summary for a section's clusters
 * Produces Iliane-quality multi-paragraph analysis with key indicators
 */
async function generateSectionSummary(
  section: SectionConfig,
  clusters: ArticleCluster[],
  google: ReturnType<typeof createGoogleGenerativeAI>,
  userProfile?: UserProfileForBrief
): Promise<string> {
  if (clusters.length === 0) {
    return "";
  }

  // Build rich context from each cluster including full article text
  const clusterContext = clusters
    .map((cluster, i) => {
      const sources = Array.from(new Set(cluster.articles.map((a) => a.sourceName)));
      const articleDetails = cluster.articles
        .slice(0, 5) // Use more articles for richer analysis
        .map((a) => `**${a.title}** (${a.sourceName}):\n${a.embeddingText.slice(0, 800)}`)
        .join("\n\n");

      return `### Story ${i + 1}: ${cluster.title}
**Coverage**: ${cluster.articles.length} articles from ${sources.length} sources (${sources.slice(0, 5).join(", ")})
**Topics**: ${cluster.topics.join(", ") || "General"}

**Source Material**:
${articleDetails}`;
    })
    .join("\n\n---\n\n");

  const sectionPrompt = getSectionPrompt(section, userProfile);

  // Get word count target based on section type
  const wordTargets: Record<SectionConfig["type"], string> = {
    for_you: "400-600 words (deeper, more relevant to user)",
    what_matters: "300-450 words (concise but complete)",
    geographic: "250-400 words (brief regional updates)",
    topic: "350-500 words (technical depth)",
  };
  const wordTarget = wordTargets[section.type] || "300-450 words";

  // Add "For Your Desk" intro for personalized sections
  const forYourDeskInstruction = section.type === "for_you" && userProfile
    ? `
**For Your Desk**: Begin each story with 1-2 sentences directly connecting the news to the reader's ${userProfile.work?.industry || "industry"} and ${userProfile.work?.role || "role"}. Make it immediately clear why THEY specifically should care.
`
    : "";

  const result = await generateText({
    model: google("gemini-2.5-flash"),
    temperature: 0.4, // Slightly higher for more natural writing
    prompt: `${sectionPrompt}

You are writing a professional intelligence brief in the **Axios Smart Brevity** style—the format used by top newsletters like Axios, Politico Playbook, and Morning Brew. Your analysis should be scannable, substantive, and respect the reader's time.

## Source Material

${clusterContext}

## Instructions

For EACH story cluster above, write a complete news story analysis following this **Smart Brevity** structure:

### [Story Number]. [Active, Compelling Headline]
${forYourDeskInstruction}
**Why This Matters**: 2-3 sentences on the significance and immediate relevance. Answer: Why should a busy reader care about this RIGHT NOW?

**What's Happening**:
- [Key development with specific numbers/names/dates]
- [Another concrete development]
- [Official statements or reactions]
- [Additional context if needed]

**The Big Picture**: 2-3 paragraphs analyzing the implications:
- Immediate impact on stakeholders
- Connection to broader trends
- Second-order effects
- What to watch next

**Key Indicators**:
📊 [Specific metric or decision to monitor]
⏰ [Timeline or date to watch]
🎯 [Data point that signals change]

---

## Smart Brevity Guidelines
- **Lead with WHY**: Every story opens with why it matters, not what happened
- **Be specific**: Include concrete numbers, names, and dates—no vague language
- **Use active voice**: "Apple launched" not "A new product was launched by Apple"
- **Front-load value**: The first sentence of each section should deliver the key insight
- **Target word count**: ${wordTarget}
- **Avoid hedging**: Write with confidence—"This signals" not "This might suggest"
- **No filler**: Cut phrases like "It's worth noting" or "Interestingly"
- The analysis should feel like it's from a senior analyst briefing a time-pressed executive`,
  });

  return result.text;
}

/**
 * Get section-specific prompt guidance with Smart Brevity context
 */
function getSectionPrompt(section: SectionConfig, userProfile?: UserProfileForBrief): string {
  switch (section.type) {
    case "what_matters":
      return `You are a senior intelligence analyst writing the 'What Matters Now' section—the opener that busy executives read first.

SECTION GOAL: Surface the 2-3 most consequential global developments that decision-makers need to know TODAY.

VOICE: Authoritative but accessible. Think "trusted advisor" not "academic paper."`;

    case "geographic":
      return `You are a regional correspondent covering ${section.title} for an executive audience.

SECTION GOAL: Deliver region-specific developments that have cross-border implications or signal emerging trends.

VOICE: On-the-ground expertise. Focus on developments that wouldn't make global headlines but matter for anyone with ${section.title} exposure.`;

    case "topic":
      return `You are a domain expert writing the ${section.title} section for technically-savvy readers.

SECTION GOAL: Cover developments in this space with enough depth for specialists while remaining accessible to generalists.

VOICE: Expert but not jargon-heavy. Translate technical significance into business impact.`;

    case "for_you":
      return buildForYouPrompt(userProfile);

    default:
      return "You are an intelligence analyst creating a concise brief in Smart Brevity format.";
  }
}

/**
 * Build a personalized prompt for the "For You" section based on user profile
 * Uses Smart Brevity format with personalized context hooks
 */
function buildForYouPrompt(userProfile?: UserProfileForBrief): string {
  if (!userProfile) {
    return `You are writing the 'For You' section—personalized intelligence tailored to the reader's professional context.

SECTION GOAL: Surface stories that directly impact the reader's work, industry, or stated interests.

VOICE: Personal and direct. Use "you" and "your" to make connections explicit.`;
  }

  const parts: string[] = [
    `You are writing the 'For You' section—the most valuable part of the brief because it's tailored specifically to THIS reader.`,
    "",
    "READER PROFILE:",
  ];

  if (userProfile.work) {
    const work = userProfile.work;
    if (work.industry) parts.push(`• Industry: ${work.industry}`);
    if (work.role) parts.push(`• Role: ${work.role}`);
    if (work.seniority) parts.push(`• Level: ${work.seniority}`);
    if (work.company) parts.push(`• Company type: ${work.company}`);
  }

  if (userProfile.interests) {
    const interests = userProfile.interests;
    if (interests.topics?.length) parts.push(`• Tracks: ${interests.topics.join(", ")}`);
    if (interests.passions?.length) parts.push(`• Cares deeply about: ${interests.passions.join(", ")}`);
  }

  if (userProfile.geography) {
    const geo = userProfile.geography;
    if (geo.location) parts.push(`• Based in: ${geo.location}`);
    if (geo.regionsOfInterest?.length) parts.push(`• Watches regions: ${geo.regionsOfInterest.join(", ")}`);
  }

  if (userProfile.focusQuery) {
    parts.push(``, `🎯 PRIORITY FOCUS: "${userProfile.focusQuery}"`);
  }

  parts.push(
    "",
    "SECTION GOAL: Make every story feel hand-picked for this specific reader. The 'Why This Matters' should explicitly connect to their industry, role, or interests.",
    "",
    "VOICE: Direct and personal. Write as if you're a trusted colleague saying 'you need to see this because...'",
    "",
    `STYLE: ${userProfile.preferences?.briefStyle === "executive" ? "Executive summary style—decisions and implications first" : userProfile.preferences?.briefStyle === "technical" ? "Technical depth—include data and methodology" : userProfile.preferences?.briefStyle === "conversational" ? "Conversational tone—explain like a colleague over coffee" : "Analytical—balanced depth with clear reasoning"}`
  );

  return parts.join("\n");
}

/**
 * Type for research article converted to cluster-compatible format
 */
export type ResearchArticle = {
  id: number; // Generated ID (negative to avoid collision with DB articles)
  title: string;
  url: string;
  embeddingText: string;
  embedding: number[]; // Empty array for research articles
  publishedAt: Date | null;
  sourceName: string;
  topics?: string[];
  geography?: string;
  isResearch: true; // Flag to identify research articles
};

let researchArticleIdCounter = -1;

/**
 * Convert Exa search result to ArticleForSection format
 */
function convertExaToArticle(exa: ExaSearchResult, queryTopics: string[]): ResearchArticle {
  const id = researchArticleIdCounter--;
  const domain = new URL(exa.url).hostname.replace("www.", "");

  return {
    id,
    title: exa.title || "Untitled",
    url: exa.url,
    embeddingText: exa.text?.slice(0, 1000) || "",
    embedding: [], // Research articles don't have embeddings
    publishedAt: exa.publishedDate ? new Date(exa.publishedDate) : null,
    sourceName: domain,
    topics: queryTopics,
    isResearch: true,
  };
}

/**
 * Map discovery section IDs to geography values and section types
 */
const DISCOVERY_SECTION_MAP: Record<string, { geography?: string; sectionType: string }> = {
  breaking: { sectionType: "what_matters" },
  us: { geography: "united states", sectionType: "geographic" },
  europe: { geography: "europe", sectionType: "geographic" },
  asia: { geography: "asia", sectionType: "geographic" },
  tech: { sectionType: "topic" },
  geopolitics: { sectionType: "topic" },
  markets: { sectionType: "topic" },
};

/**
 * Create research clusters from Exa results
 * Groups articles by query intent, creating separate clusters for personalization
 */
export function createResearchClusters(
  researchResults: { query: ResearchQuery; articles: ExaSearchResult[] }[]
): ArticleCluster[] {
  const researchClusters: ArticleCluster[] = [];

  for (const result of researchResults) {
    if (result.articles.length === 0) continue;

    // Extract topics from query for matching
    const queryTopics = extractTopicsFromQuery(result.query.query);

    // Check if this is a discovery query and extract section info
    let discoveryGeography: string | undefined;
    let discoverySectionId: string | undefined;
    if (result.query.relatedClusterTitle?.startsWith("discovery_")) {
      discoverySectionId = result.query.relatedClusterTitle.replace("discovery_", "");
      const sectionInfo = DISCOVERY_SECTION_MAP[discoverySectionId];
      if (sectionInfo?.geography) {
        discoveryGeography = sectionInfo.geography;
      }
    }

    // Convert Exa articles to ArticleForSection format
    const articles = result.articles.map((exa) =>
      convertExaToArticle(exa, queryTopics) as unknown as ArticleForSection
    );

    // Calculate score based on article count and intent priority
    const intentPriority = {
      personalize: 4,
      deepen: 3,
      broaden: 2,
      verify: 1,
    };

    const score =
      articles.length * 0.4 +
      (intentPriority[result.query.intent] ?? 1) * 0.6;

    researchClusters.push({
      title: result.articles[0]?.title || result.query.query,
      articles,
      topics: queryTopics,
      geography: discoveryGeography, // Set geography from discovery section
      score,
      isResearchCluster: true,
      researchIntent: result.query.intent,
      discoverySectionId, // Track which discovery section this belongs to
    } as ArticleCluster & { isResearchCluster: boolean; researchIntent: string; discoverySectionId?: string });

    logger.info("Created research cluster", {
      query: result.query.query,
      intent: result.query.intent,
      articleCount: articles.length,
      topics: queryTopics,
      geography: discoveryGeography,
      discoverySectionId,
    });
  }

  return researchClusters;
}

/**
 * Extract topics from a search query
 */
function extractTopicsFromQuery(query: string): string[] {
  // Common topic keywords to look for
  const topicKeywords = [
    "AI", "artificial intelligence", "machine learning", "technology", "tech",
    "startups", "venture capital", "crypto", "blockchain", "climate",
    "politics", "geopolitics", "economy", "markets", "finance",
    "healthcare", "biotech", "energy", "defense", "security",
  ];

  const queryLower = query.toLowerCase();
  const topics = topicKeywords.filter((topic) =>
    queryLower.includes(topic.toLowerCase())
  );

  // If no matches, use first few words as topic
  if (topics.length === 0) {
    const words = query.split(" ").slice(0, 3);
    topics.push(words.join(" "));
  }

  return topics;
}

/**
 * Integrate Exa research results into clusters
 *
 * Strategy:
 * 1. For "personalize" intent queries → create dedicated clusters for "For You" section
 * 2. For "deepen" queries → add articles as supplementary context to matched clusters
 * 3. For "broaden"/"verify" queries → create new clusters if significant enough
 */
export function integrateResearchResults(
  clusters: ArticleCluster[],
  researchResults: { query: ResearchQuery; articles: ExaSearchResult[] }[]
): ArticleCluster[] {
  if (!researchResults || researchResults.length === 0) {
    return clusters;
  }

  const enrichedClusters = [...clusters];

  // Separate research results by intent
  const personalizeResults = researchResults.filter((r) => r.query.intent === "personalize");
  const deepenResults = researchResults.filter((r) => r.query.intent === "deepen");
  const broadenResults = researchResults.filter((r) =>
    r.query.intent === "broaden" || r.query.intent === "verify"
  );

  // 1. Create dedicated clusters from "personalize" queries (highest priority for "For You")
  const personalizedClusters = createResearchClusters(personalizeResults);

  // Add personalized clusters at the beginning (they'll be picked up by "For You" section)
  enrichedClusters.unshift(...personalizedClusters);

  logger.info("Added personalized research clusters", {
    count: personalizedClusters.length,
    totalArticles: personalizedClusters.reduce((sum, c) => sum + c.articles.length, 0),
  });

  // 2. For "deepen" results, add as supplementary content to matched clusters
  for (const result of deepenResults) {
    if (result.articles.length === 0) continue;

    const matchingCluster = enrichedClusters.find((c) =>
      result.query.relatedClusterTitle &&
      c.title.toLowerCase().includes(result.query.relatedClusterTitle.toLowerCase())
    );

    if (matchingCluster) {
      // Add research articles to existing cluster
      const queryTopics = extractTopicsFromQuery(result.query.query);
      const newArticles = result.articles.map((exa) =>
        convertExaToArticle(exa, queryTopics) as unknown as ArticleForSection
      );
      matchingCluster.articles.push(...newArticles);
      matchingCluster.score += newArticles.length * 0.2; // Boost score

      logger.info("Enriched existing cluster with research", {
        clusterTitle: matchingCluster.title,
        addedArticles: newArticles.length,
      });
    }
  }

  // 3. Create new clusters from "broaden"/"verify" queries if they have enough articles
  const broadenClusters = createResearchClusters(
    broadenResults.filter((r) => r.articles.length >= 3)
  );
  enrichedClusters.push(...broadenClusters);

  logger.info("Research integration complete", {
    originalClusters: clusters.length,
    finalClusters: enrichedClusters.length,
    personalizedClusters: personalizedClusters.length,
    broadenClusters: broadenClusters.length,
  });

  // Re-sort by score
  return enrichedClusters.sort((a, b) => b.score - a.score);
}

// Re-export UserProfileForBrief for backwards compatibility
export type { UserProfileForBrief } from "./types/userProfile";

/**
 * Generate a full sectioned brief
 */
export async function generateSectionedBrief(
  articles: ArticleForSection[],
  sections: SectionConfig[] = DEFAULT_SECTIONS,
  researchResults?: { query: ResearchQuery; articles: ExaSearchResult[] }[],
  userProfile?: UserProfileForBrief
): Promise<SectionedBrief> {
  logger.info("Generating sectioned brief", {
    articleCount: articles.length,
    sectionCount: sections.length,
  });

  // Initialize Google AI
  const google = createGoogleGenerativeAI({
    apiKey: process.env.GEMINI_API_KEY!,
    baseURL:
      process.env.GEMINI_BASE_URL ||
      "https://generativelanguage.googleapis.com/v1beta",
  });

  // Cluster articles
  const clusters = clusterArticles(articles, 0.65);
  logger.info("Clustered articles", { clusterCount: clusters.length });

  // Integrate research results if available
  const enrichedClusters = researchResults
    ? integrateResearchResults(clusters, researchResults)
    : clusters;

  // Apply personalization with MMR diversity-aware re-ranking
  // This filters blocked content, scores by relevance, and ensures diversity
  const rankedClusters = personalizeAndRank(enrichedClusters, userProfile as UserProfile | undefined, {
    maxResults: 30, // Keep enough clusters for all sections
    enableSerendipity: true,
    serendipityRatio: 0.12, // 12% serendipitous content
  });

  logger.info("Applied personalization ranking", {
    inputClusters: enrichedClusters.length,
    outputClusters: rankedClusters.length,
    hasUserProfile: !!userProfile,
  });

  // Allocate clusters to sections
  const allocation = allocateClustersToSections(rankedClusters, sections);

  // Generate content for each section
  const briefSections: BriefSection[] = [];

  for (const section of sections.sort((a, b) => a.priority - b.priority)) {
    const sectionClusters = allocation.get(section.id) ?? [];

    if (sectionClusters.length === 0) {
      logger.info(`Skipping empty section: ${section.title}`);
      continue;
    }

    logger.info(`Generating section: ${section.title}`, {
      clusterCount: sectionClusters.length,
    });

    const content = await generateSectionSummary(section, sectionClusters, google, userProfile);

    briefSections.push({
      id: section.id,
      title: section.title,
      type: section.type,
      content,
      clusters: sectionClusters,
      articleCount: sectionClusters.reduce((sum, c) => sum + c.articles.length, 0),
    });
  }

  // Calculate totals
  const usedArticles = briefSections.reduce((sum, s) => sum + s.articleCount, 0);
  const uniqueSources = new Set(
    briefSections.flatMap((s) =>
      s.clusters.flatMap((c) => c.articles.map((a) => a.sourceName))
    )
  ).size;

  // Format date for title
  const now = new Date();
  const month = MONTH_NAMES[now.getUTCMonth()];
  const day = now.getUTCDate();
  const year = now.getUTCFullYear();
  const title = `Intelligence Brief - ${month} ${day}, ${year}`;

  // Generate markdown
  const markdown = formatBriefAsMarkdown(title, briefSections, usedArticles, uniqueSources);

  return {
    title,
    sections: briefSections,
    totalArticles: articles.length,
    totalSources: uniqueSources,
    usedArticles,
    markdown,
  };
}

/**
 * Estimate reading time based on word count (average 200 words/min for detailed content)
 */
function estimateReadingTime(text: string): number {
  const wordCount = text.split(/\s+/).length;
  return Math.ceil(wordCount / 200);
}

/**
 * Format the brief as markdown with Smart Brevity enhancements
 */
function formatBriefAsMarkdown(
  title: string,
  sections: BriefSection[],
  usedArticles: number,
  uniqueSources: number
): string {
  // Calculate total reading time
  const totalReadingTime = sections.reduce(
    (sum, s) => sum + estimateReadingTime(s.content),
    0
  );

  const sectionsMarkdown = sections
    .map((section) => {
      const sectionSources = Array.from(
        new Set(section.clusters.flatMap((c) => c.articles.map((a) => a.sourceName)))
      );
      const sectionReadTime = estimateReadingTime(section.content);

      return `## ${section.title}
*📖 ${sectionReadTime} min read • ${section.articleCount} articles*

${section.content}

*Sources: ${sectionSources.slice(0, 5).join(", ")}${sectionSources.length > 5 ? ` +${sectionSources.length - 5} more` : ""}*`;
    })
    .join("\n\n---\n\n");

  return `# ${title}

*📖 ${totalReadingTime} min total • ${usedArticles} articles from ${uniqueSources} sources across ${sections.length} sections*

---

${sectionsMarkdown}

---

*Generated by Meridian Intelligence*
`;
}
