import { task, logger } from "@trigger.dev/sdk/v3";
import { searchExa, type ExaSearchResult } from "../../lib/exaClient";
import {
  generateResearchQueries,
  generateDiscoveryQueries,
  type ClusterSummary,
  type ResearchQuery,
} from "../../lib/mastra";
import type { UserProfile } from "../briefs/generateEnhancedBrief";
import { getDb } from "../../lib/db";
import { $research_articles } from "@meridian/database";

export type DynamicExaResearchPayload = {
  clusters: ClusterSummary[];
  maxQueries?: number;
  userProfile?: UserProfile;
  runId: string; // Trigger.dev run ID for grouping saved articles
  enableDiscovery?: boolean; // Enable broader discovery queries
  discoverySections?: string[]; // Which sections to discover: ["breaking", "us", "europe", "asia", "tech", "geopolitics"]
};

// Lightweight result that doesn't include full article text
export type DynamicExaResearchResult = {
  queries: ResearchQuery[];
  articleCount: number;
  runId: string; // Used to fetch full articles from database
};

/**
 * Dynamic Exa Research Task
 *
 * Takes article clusters and:
 * 1. Uses Mastra agent to generate intelligent research queries
 * 2. Executes Exa searches in parallel
 * 3. Returns enriched article set for brief generation
 */
export const dynamicExaResearch = task({
  id: "dynamic-exa-research",
  retry: {
    maxAttempts: 2,
    factor: 2,
    minTimeoutInMs: 1000,
    maxTimeoutInMs: 10000,
  },
  run: async (payload: DynamicExaResearchPayload): Promise<DynamicExaResearchResult> => {
    const {
      clusters,
      maxQueries = 15, // Increased to accommodate discovery + personalized queries
      userProfile,
      runId,
      enableDiscovery = true, // Default to enabled for broader coverage
      discoverySections = ["breaking", "us", "europe", "asia", "tech", "geopolitics"],
    } = payload;

    logger.info("Starting dynamic Exa research", {
      clusterCount: clusters.length,
      maxQueries,
      hasUserProfile: !!userProfile,
      runId,
      enableDiscovery,
    });

    // Step 1: Generate research queries using Gemini (cluster-based + personalized)
    logger.info("Generating research queries from clusters");

    let clusterQueries: ResearchQuery[] = [];
    try {
      clusterQueries = await generateResearchQueries(clusters, userProfile);
      logger.info("Cluster-based query generation completed", { queryCount: clusterQueries.length });
    } catch (queryGenError) {
      logger.error("Failed to generate cluster queries", {
        error: queryGenError instanceof Error ? queryGenError.message : String(queryGenError),
        stack: queryGenError instanceof Error ? queryGenError.stack : undefined,
      });
    }

    // Step 2: Add discovery queries for broader news coverage
    let discoveryQueries: ResearchQuery[] = [];
    if (enableDiscovery) {
      discoveryQueries = generateDiscoveryQueries(discoverySections);
      logger.info("Generated discovery queries", {
        queryCount: discoveryQueries.length,
        sections: discoverySections,
      });
    }

    // Combine all queries: personalized first, then cluster-based, then discovery
    const allQueries = [
      ...clusterQueries.filter(q => q.intent === "personalize"),
      ...clusterQueries.filter(q => q.intent !== "personalize"),
      ...discoveryQueries,
    ];

    if (allQueries.length === 0) {
      logger.warn("No research queries generated");
      return {
        queries: [],
        articleCount: 0,
        runId,
      };
    }

    const queries = allQueries;

    logger.info("Generated research queries", {
      queryCount: queries.length,
      queries: queries.map((q) => ({ query: q.query, intent: q.intent })),
    });

    // Step 2: Sort by priority and limit
    const prioritizedQueries = queries
      .sort((a, b) => a.priority - b.priority)
      .slice(0, maxQueries);

    // Step 3: Execute Exa searches in batches (rate limit: 5 req/sec)
    logger.info("Executing Exa searches in batches", {
      queryCount: prioritizedQueries.length,
      batchSize: 4,
    });

    const BATCH_SIZE = 4; // Stay under 5 req/sec limit
    const BATCH_DELAY_MS = 1200; // 1.2s between batches for safety
    const searchResults: { query: ResearchQuery; articles: ExaSearchResult[] }[] = [];

    for (let i = 0; i < prioritizedQueries.length; i += BATCH_SIZE) {
      const batch = prioritizedQueries.slice(i, i + BATCH_SIZE);

      logger.info(`Executing batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(prioritizedQueries.length / BATCH_SIZE)}`, {
        queries: batch.map(q => q.query.slice(0, 50)),
      });

      const batchResults = await Promise.all(
        batch.map(async (query) => {
          try {
            const articles = await searchExa({
              query: query.query,
              num_results: query.numResults,
              days_back: query.daysBack,
              use_autoprompt: true,
              config_schema_version: "1.0",
            });

            logger.info("Exa search completed", {
              query: query.query,
              resultCount: articles.length,
            });

            return {
              query,
              articles,
            };
          } catch (error) {
            logger.error("Exa search failed", {
              query: query.query,
              error: error instanceof Error ? error.message : "Unknown error",
            });

            return {
              query,
              articles: [] as ExaSearchResult[],
            };
          }
        })
      );

      searchResults.push(...batchResults);

      // Add delay before next batch (except for the last batch)
      if (i + BATCH_SIZE < prioritizedQueries.length) {
        await new Promise(resolve => setTimeout(resolve, BATCH_DELAY_MS));
      }
    }

    const totalArticles = searchResults.reduce(
      (sum, r) => sum + r.articles.length,
      0
    );

    logger.info("Dynamic Exa research complete", {
      queriesExecuted: searchResults.length,
      totalArticles,
    });

    // Save articles to database to avoid large payload in Trigger.dev return
    const db = getDb();
    let savedCount = 0;

    for (const result of searchResults) {
      for (const article of result.articles) {
        try {
          await db.insert($research_articles).values({
            run_id: runId,
            query: result.query.query,
            query_intent: result.query.intent,
            url: article.url,
            title: article.title || null,
            text: article.text || null,
            author: article.author || null,
            published_date: article.publishedDate ? new Date(article.publishedDate) : null,
            score: article.score ? Math.round(article.score * 1000) : null,
          });
          savedCount++;
        } catch (error) {
          logger.warn("Failed to save research article", {
            url: article.url,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    logger.info("Saved research articles to database", {
      savedCount,
      runId,
    });

    // Return lightweight result - full articles can be fetched from database by runId
    return {
      queries: prioritizedQueries,
      articleCount: savedCount,
      runId,
    };
  },
});
