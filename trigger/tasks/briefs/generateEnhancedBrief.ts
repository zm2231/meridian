import { task, logger } from "@trigger.dev/sdk/v3";
import { getDb } from "../../lib/db";
import {
  $data_sources,
  $ingested_items,
  $reports,
  $research_articles,
  eq,
  gte,
  and,
  isNotNull,
  desc,
  sql,
} from "@meridian/database";
import {
  generateSectionedBrief,
  DEFAULT_SECTIONS,
  type ArticleForSection,
  type SectionConfig,
} from "../../lib/sectionedBriefGenerator";
import { dynamicExaResearch, type DynamicExaResearchResult } from "../exa/dynamicExaResearch";
import type { ClusterSummary, ResearchQuery } from "../../lib/mastra";
import type { ExaSearchResult } from "../../lib/exaClient";

/**
 * Comprehensive user profile for personalized brief generation.
 * Designed to be passed by an AI assistant when generating briefs.
 */
export type UserProfile = {
  // Professional context
  work?: {
    industry?: string;        // e.g., "Technology", "Finance", "Healthcare"
    company?: string;         // e.g., "Startup", "Fortune 500", "Government"
    role?: string;            // e.g., "Software Engineer", "Product Manager", "Executive"
    seniority?: string;       // e.g., "IC", "Manager", "Director", "C-Suite"
  };

  // Personal interests
  interests?: {
    hobbies?: string[];       // e.g., ["photography", "hiking", "chess"]
    passions?: string[];      // e.g., ["climate action", "education equity", "open source"]
    topics?: string[];        // e.g., ["AI/ML", "geopolitics", "space exploration"]
  };

  // Geographic relevance
  geography?: {
    location?: string;        // e.g., "San Francisco, CA"
    country?: string;         // e.g., "United States"
    regionsOfInterest?: string[];  // e.g., ["Asia Pacific", "Europe", "Middle East"]
  };

  // Content preferences
  preferences?: {
    briefStyle?: "analytical" | "executive" | "conversational" | "technical";
    depth?: "summary" | "detailed" | "deep-dive";
    focusAreas?: string[];    // Specific topics to prioritize
    avoidTopics?: string[];   // Topics to de-prioritize
  };

  // Optional: specific focus for this brief
  focusQuery?: string;        // e.g., "How will tariffs affect semiconductor supply chains?"
};

type GenerateEnhancedBriefPayload = {
  lookbackHours?: number;
  minArticles?: number;
  sections?: SectionConfig[];
  enableResearch?: boolean;
  maxResearchQueries?: number;
  // NEW: User profile for personalization
  userProfile?: UserProfile;
  // NEW: Include personalized "For You" section
  includeForYouSection?: boolean;
};

type GenerateEnhancedBriefResult = {
  reportId: number;
  slug: string;
  url: string;
  title: string;
  articlesUsed: number;
  sectionCount: number;
  totalArticles: number;
  totalSources: number;
  researchQueriesExecuted?: number;
  researchArticlesFound?: number;
};

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * Generates an enhanced multi-section intelligence brief with dynamic Exa research.
 *
 * Pipeline:
 * 1. Query recent processed articles (with embeddings)
 * 2. Cluster articles by embedding similarity
 * 3. Generate research queries using Mastra agent
 * 4. Execute Exa research for knowledge gaps
 * 5. Integrate research into clusters
 * 6. Generate sectioned brief with geographic/topic organization
 * 7. Save to database
 */
export const generateEnhancedBrief = task({
  id: "generate-enhanced-brief",
  retry: {
    maxAttempts: 2,
    factor: 2,
    minTimeoutInMs: 5000,
    maxTimeoutInMs: 30000,
  },
  run: async (payload: GenerateEnhancedBriefPayload): Promise<GenerateEnhancedBriefResult> => {
    const db = getDb();
    const lookbackHours = payload.lookbackHours ?? 48;
    const minArticles = payload.minArticles ?? 10;
    const enableResearch = payload.enableResearch ?? true;
    const maxResearchQueries = payload.maxResearchQueries ?? 15; // Increased to accommodate discovery queries
    const userProfile = payload.userProfile;
    const includeForYouSection = payload.includeForYouSection ?? !!userProfile;

    // Build sections: default + optional "For You" section based on user profile
    let sections = payload.sections ?? [...DEFAULT_SECTIONS];

    if (includeForYouSection && userProfile) {
      // Create personalized "For You" section based on user profile
      const forYouSection: SectionConfig = {
        id: "for_you",
        title: "For You",
        type: "for_you",
        maxArticles: 5,
        priority: 0, // Highest priority - appears first
        filter: {
          topics: [
            ...(userProfile.work?.industry ? [userProfile.work.industry] : []),
            ...(userProfile.interests?.topics ?? []),
            ...(userProfile.interests?.passions ?? []),
            ...(userProfile.preferences?.focusAreas ?? []),
          ],
          geography: userProfile.geography?.regionsOfInterest,
        },
      };
      sections = [forYouSection, ...sections];
    }

    logger.info("Starting enhanced brief generation", {
      lookbackHours,
      minArticles,
      sectionCount: sections.length,
      enableResearch,
      hasUserProfile: !!userProfile,
      includeForYouSection,
    });

    // Calculate cutoff time
    const cutoffTime = new Date(Date.now() - lookbackHours * 60 * 60 * 1000);

    // Query total articles in lookback period
    const totalCountResult = await db
      .select({ count: sql<number>`count(*)::int` })
      .from($ingested_items)
      .where(gte($ingested_items.ingested_at, cutoffTime));

    const totalArticles = totalCountResult[0]?.count ?? 0;

    // Query unique sources in lookback period
    const sourcesResult = await db
      .select({ count: sql<number>`count(distinct ${$ingested_items.data_source_id})::int` })
      .from($ingested_items)
      .where(gte($ingested_items.ingested_at, cutoffTime));

    const totalSources = sourcesResult[0]?.count ?? 0;

    logger.info("Found articles in lookback period", {
      totalArticles,
      totalSources,
    });

    // Fetch processed articles with embeddings
    const processedArticles = await db
      .select({
        id: $ingested_items.id,
        title: $ingested_items.display_title,
        url: $ingested_items.url_to_original,
        embeddingText: $ingested_items.embedding_text,
        embedding: $ingested_items.embedding,
        publishedAt: $ingested_items.published_at,
        sourceName: $data_sources.name,
        dataSourceId: $ingested_items.data_source_id,
        analysisPayload: $ingested_items.analysis_payload,
      })
      .from($ingested_items)
      .innerJoin($data_sources, eq($ingested_items.data_source_id, $data_sources.id))
      .where(
        and(
          isNotNull($ingested_items.embedding),
          isNotNull($ingested_items.embedding_text),
          gte($ingested_items.ingested_at, cutoffTime)
        )
      )
      .orderBy(desc($ingested_items.ingested_at))
      .limit(150);

    logger.info("Fetched articles with embeddings", {
      count: processedArticles.length,
    });

    const needsBootstrap = processedArticles.length < minArticles;

    if (needsBootstrap && !enableResearch) {
      throw new Error(
        `Not enough articles with embeddings (${processedArticles.length}). Minimum required: ${minArticles}. Enable research to bootstrap from Exa.`
      );
    }

    if (needsBootstrap) {
      logger.info("Not enough RSS articles, will bootstrap from Exa research", {
        rssArticles: processedArticles.length,
        minRequired: minArticles,
      });
    }

    // Transform to expected type
    const articlesForBrief: ArticleForSection[] = processedArticles
      .filter((a) => a.title && a.embeddingText && a.embedding)
      .map((a) => {
        // Extract topics and geography from analysis payload if available
        const analysis = a.analysisPayload as { topic?: string; geography?: string } | null;

        return {
          id: a.id,
          title: a.title!,
          url: a.url ?? "",
          embeddingText: a.embeddingText!,
          embedding: a.embedding as number[],
          publishedAt: a.publishedAt,
          sourceName: a.sourceName ?? "Unknown",
          topics: analysis?.topic ? [analysis.topic] : undefined,
          geography: analysis?.geography,
        };
      });

    // Execute dynamic research if enabled (always run when bootstrapping or supplementing)
    let researchOutput: DynamicExaResearchResult | null = null;
    let researchResults: { query: ResearchQuery; articles: ExaSearchResult[] }[] | undefined;

    if (enableResearch) {
      logger.info("Executing dynamic Exa research", {
        mode: needsBootstrap ? "bootstrap" : "supplement",
      });

      // Generate unique run ID for this research batch
      const researchRunId = `research_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      // Create cluster summaries for research agent
      const clusterSummaries: ClusterSummary[] = articlesForBrief
        .slice(0, 20) // Use top 20 articles for cluster analysis
        .reduce((acc, article, index) => {
          // Simple grouping for research - every 4 articles becomes a "cluster"
          const clusterIndex = Math.floor(index / 4);
          if (!acc[clusterIndex]) {
            acc[clusterIndex] = {
              title: article.title,
              articleCount: 1,
              sources: [article.sourceName],
              topics: article.topics ?? [],
              geography: article.geography,
              embeddingTextSample: article.embeddingText,
            };
          } else {
            acc[clusterIndex].articleCount++;
            if (!acc[clusterIndex].sources.includes(article.sourceName)) {
              acc[clusterIndex].sources.push(article.sourceName);
            }
            if (article.topics) {
              acc[clusterIndex].topics.push(...article.topics);
            }
          }
          return acc;
        }, [] as ClusterSummary[]);

      try {
        const result = await dynamicExaResearch.triggerAndWait({
          clusters: clusterSummaries,
          maxQueries: maxResearchQueries,
          userProfile,
          runId: researchRunId,
          enableDiscovery: true, // Enable broader news coverage queries
        });

        if (result.ok) {
          researchOutput = result.output;
          logger.info("Dynamic research completed", {
            queriesExecuted: researchOutput.queries.length,
            articlesFound: researchOutput.articleCount,
          });

          // Fetch full articles from database
          if (researchOutput.articleCount > 0) {
            const savedArticles = await db
              .select()
              .from($research_articles)
              .where(eq($research_articles.run_id, researchRunId));

            logger.info("Fetched research articles from database", {
              count: savedArticles.length,
            });

            // Group articles by query and convert to ExaSearchResult format
            const articlesByQuery = new Map<string, ExaSearchResult[]>();
            for (const article of savedArticles) {
              const key = `${article.query}|${article.query_intent}`;
              if (!articlesByQuery.has(key)) {
                articlesByQuery.set(key, []);
              }
              articlesByQuery.get(key)!.push({
                url: article.url,
                title: article.title || undefined,
                text: article.text || undefined,
                author: article.author || undefined,
                publishedDate: article.published_date?.toISOString(),
                score: article.score ? article.score / 1000 : undefined,
              });
            }

            // Build research results matching the expected format
            researchResults = researchOutput.queries.map((query) => {
              const key = `${query.query}|${query.intent}`;
              return {
                query,
                articles: articlesByQuery.get(key) || [],
              };
            });
          }
        }
      } catch (error) {
        logger.warn("Dynamic research failed, continuing without it", {
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }

    // Generate the sectioned brief
    logger.info("Generating sectioned brief", {
      articleCount: articlesForBrief.length,
      sectionCount: sections.length,
    });

    const brief = await generateSectionedBrief(
      articlesForBrief,
      sections,
      researchResults,
      userProfile
    );

    logger.info("Sectioned brief generated", {
      sectionCount: brief.sections.length,
      usedArticles: brief.usedArticles,
    });

    // Save to database
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, "0");
    const day = String(now.getUTCDate()).padStart(2, "0");
    const slug = `${year}-${month}-${day}`;

    // Extract TLDR from first section
    const tldr = brief.sections[0]?.content.split("\n").find(
      (line) => line.trim().length > 50 && !line.startsWith("#")
    )?.trim();

    const [inserted] = await db
      .insert($reports)
      .values({
        title: brief.title,
        content: brief.markdown,
        totalArticles,
        totalSources,
        usedArticles: brief.usedArticles,
        usedSources: brief.totalSources,
        tldr,
        model_author: "Gemini 2.5 Flash + Mastra",
        clustering_params: {
          threshold: 0.65,
          sections: sections.map((s) => s.id),
          lookbackHours,
          enableResearch,
          researchQueriesExecuted: researchOutput?.queries.length ?? 0,
        },
      })
      .returning({ id: $reports.id });

    // Generate URL
    const baseUrl = process.env.FRONTEND_URL || "http://localhost:3000";
    const url = `${baseUrl}/briefs/${slug}`;

    logger.info("Enhanced brief saved successfully", {
      reportId: inserted.id,
      slug,
      url,
    });

    return {
      reportId: inserted.id,
      slug,
      url,
      title: brief.title,
      articlesUsed: brief.usedArticles,
      sectionCount: brief.sections.length,
      totalArticles,
      totalSources,
      researchQueriesExecuted: researchOutput?.queries.length,
      researchArticlesFound: researchOutput?.articleCount,
    };
  },
});
