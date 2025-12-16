import { task, logger } from "@trigger.dev/sdk/v3";
import { searchExa, type ExaSearchResult } from "../../lib/exaClient";
import {
  generateResearchQueries,
  type ClusterSummary,
  type ResearchQuery,
} from "../../lib/mastra";
import type { UserProfile } from "../briefs/generateEnhancedBrief";

export type DynamicExaResearchPayload = {
  clusters: ClusterSummary[];
  maxQueries?: number;
  userProfile?: UserProfile;
};

export type DynamicExaResearchResult = {
  queries: ResearchQuery[];
  results: {
    query: ResearchQuery;
    articles: ExaSearchResult[];
  }[];
  totalArticles: number;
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
    const { clusters, maxQueries = 5, userProfile } = payload;

    logger.info("Starting dynamic Exa research", {
      clusterCount: clusters.length,
      maxQueries,
      hasUserProfile: !!userProfile,
    });

    // Step 1: Generate research queries using Mastra agent
    logger.info("Generating research queries from clusters");
    const queries = await generateResearchQueries(clusters, userProfile);

    if (queries.length === 0) {
      logger.warn("No research queries generated");
      return {
        queries: [],
        results: [],
        totalArticles: 0,
      };
    }

    logger.info("Generated research queries", {
      queryCount: queries.length,
      queries: queries.map((q) => ({ query: q.query, intent: q.intent })),
    });

    // Step 2: Sort by priority and limit
    const prioritizedQueries = queries
      .sort((a, b) => a.priority - b.priority)
      .slice(0, maxQueries);

    // Step 3: Execute Exa searches in parallel
    logger.info("Executing Exa searches", {
      queryCount: prioritizedQueries.length,
    });

    const searchResults = await Promise.all(
      prioritizedQueries.map(async (query) => {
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

    const totalArticles = searchResults.reduce(
      (sum, r) => sum + r.articles.length,
      0
    );

    logger.info("Dynamic Exa research complete", {
      queriesExecuted: searchResults.length,
      totalArticles,
    });

    return {
      queries: prioritizedQueries,
      results: searchResults,
      totalArticles,
    };
  },
});
