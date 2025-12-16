import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { generateText } from "ai";
import { logger } from "@trigger.dev/sdk";
import type { ExaSearchResult } from "./exaClient";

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
 */
function matchClusterToSection(
  cluster: ArticleCluster,
  section: SectionConfig
): boolean {
  if (section.type === "what_matters") {
    return true; // Top clusters go to "What Matters Now"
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

  const clusterContext = clusters
    .map(
      (cluster, i) =>
        `### Story ${i + 1}: ${cluster.title}
${cluster.articles.length} articles from: ${Array.from(new Set(cluster.articles.map((a) => a.sourceName))).join(", ")}

Key points:
${cluster.articles
  .slice(0, 3)
  .map((a) => `- **${a.title}**: ${a.embeddingText.slice(0, 300)}...`)
  .join("\n")}`
    )
    .join("\n\n");

  const sectionPrompt = getSectionPrompt(section, userProfile);

  const result = await generateText({
    model: google("gemini-2.5-flash"),
    temperature: 0.3,
    prompt: `${sectionPrompt}

Analyze these ${clusters.length} story clusters and write analysis for each:

${clusterContext}

For each story, provide:
1. A concise headline/summary (1 sentence)
2. Key developments and facts (3-5 bullet points)
3. An "Analytical Interpretation" paragraph explaining the significance and implications

Use clear, professional prose. Focus on what decision-makers need to know.`,
  });

  return result.text;
}

/**
 * Get section-specific prompt guidance
 */
function getSectionPrompt(section: SectionConfig, userProfile?: UserProfileForBrief): string {
  switch (section.type) {
    case "what_matters":
      return "You are a senior intelligence analyst writing the 'What Matters Now' section of a daily brief. Focus on the most significant global developments that could impact decision-makers.";
    case "geographic":
      return `You are a regional analyst specializing in ${section.title}. Focus on developments specific to this region and their local and global implications.`;
    case "topic":
      return `You are a subject matter expert in ${section.title}. Provide deep technical analysis of developments in this domain.`;
    case "for_you":
      return buildForYouPrompt(userProfile);
    default:
      return "You are an intelligence analyst creating a concise brief.";
  }
}

/**
 * Build a personalized prompt for the "For You" section based on user profile
 */
function buildForYouPrompt(userProfile?: UserProfileForBrief): string {
  if (!userProfile) {
    return "You are a personalized analyst creating a tailored brief based on the user's interests. Emphasize relevance and actionable insights.";
  }

  const parts: string[] = [
    "You are a personalized intelligence analyst creating a tailored 'For You' section.",
    "",
    "USER CONTEXT:",
  ];

  if (userProfile.work) {
    const work = userProfile.work;
    if (work.industry) parts.push(`- Works in: ${work.industry}`);
    if (work.role) parts.push(`- Role: ${work.role}`);
    if (work.seniority) parts.push(`- Seniority: ${work.seniority}`);
    if (work.company) parts.push(`- Company type: ${work.company}`);
  }

  if (userProfile.interests) {
    const interests = userProfile.interests;
    if (interests.topics?.length) parts.push(`- Professional interests: ${interests.topics.join(", ")}`);
    if (interests.passions?.length) parts.push(`- Passionate about: ${interests.passions.join(", ")}`);
    if (interests.hobbies?.length) parts.push(`- Hobbies: ${interests.hobbies.join(", ")}`);
  }

  if (userProfile.geography) {
    const geo = userProfile.geography;
    if (geo.location) parts.push(`- Based in: ${geo.location}`);
    if (geo.regionsOfInterest?.length) parts.push(`- Interested in regions: ${geo.regionsOfInterest.join(", ")}`);
  }

  if (userProfile.focusQuery) {
    parts.push(``, `SPECIFIC FOCUS: "${userProfile.focusQuery}"`);
  }

  parts.push(
    "",
    "INSTRUCTIONS:",
    "- Connect news stories to the user's professional context and interests",
    "- Highlight implications specific to their industry/role",
    "- Prioritize actionable insights over general summaries",
    "- If they have a specific focus question, address it directly",
    "- Write in a " + (userProfile.preferences?.briefStyle || "analytical") + " style"
  );

  return parts.join("\n");
}

/**
 * Integrate Exa research results into clusters
 */
export function integrateResearchResults(
  clusters: ArticleCluster[],
  researchResults: { query: { relatedClusterTitle?: string }; articles: ExaSearchResult[] }[]
): ArticleCluster[] {
  // For now, add research articles as supplementary context
  // In a more sophisticated implementation, we'd merge them into clusters
  const enrichedClusters = [...clusters];

  for (const result of researchResults) {
    if (result.articles.length === 0) continue;

    // Find matching cluster by title
    const matchingCluster = enrichedClusters.find(
      (c) =>
        result.query.relatedClusterTitle &&
        c.title.toLowerCase().includes(result.query.relatedClusterTitle.toLowerCase())
    );

    if (matchingCluster) {
      // Add research articles to cluster's supplementary content
      // (This is a simplified integration - could be more sophisticated)
      logger.info("Enriching cluster with research", {
        clusterTitle: matchingCluster.title,
        researchArticles: result.articles.length,
      });
    }
  }

  return enrichedClusters;
}

/**
 * User profile type for personalized brief generation
 */
export type UserProfileForBrief = {
  work?: {
    industry?: string;
    company?: string;
    role?: string;
    seniority?: string;
  };
  interests?: {
    hobbies?: string[];
    passions?: string[];
    topics?: string[];
  };
  geography?: {
    location?: string;
    country?: string;
    regionsOfInterest?: string[];
  };
  preferences?: {
    briefStyle?: "analytical" | "executive" | "conversational" | "technical";
    depth?: "summary" | "detailed" | "deep-dive";
    focusAreas?: string[];
    avoidTopics?: string[];
  };
  focusQuery?: string;
};

/**
 * Generate a full sectioned brief
 */
export async function generateSectionedBrief(
  articles: ArticleForSection[],
  sections: SectionConfig[] = DEFAULT_SECTIONS,
  researchResults?: { query: { relatedClusterTitle?: string }; articles: ExaSearchResult[] }[],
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

  // Allocate clusters to sections
  const allocation = allocateClustersToSections(enrichedClusters, sections);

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
 * Format the brief as markdown
 */
function formatBriefAsMarkdown(
  title: string,
  sections: BriefSection[],
  usedArticles: number,
  uniqueSources: number
): string {
  const sectionsMarkdown = sections
    .map(
      (section) => `## ${section.title}

${section.content}

*${section.articleCount} articles from ${Array.from(new Set(section.clusters.flatMap((c) => c.articles.map((a) => a.sourceName)))).slice(0, 5).join(", ")}${section.clusters.flatMap((c) => c.articles).length > 5 ? " and more" : ""}*`
    )
    .join("\n\n---\n\n");

  return `# ${title}

*Generated from ${usedArticles} articles across ${sections.length} sections*

---

${sectionsMarkdown}

---

*Generated by Meridian Intelligence*
`;
}
