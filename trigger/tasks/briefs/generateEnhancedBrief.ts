import { task, logger } from "@trigger.dev/sdk/v3";
import { getDb } from "../../lib/db";
import {
  $data_sources,
  $ingested_items,
  $reports,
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
import type { ClusterSummary } from "../../lib/mastra";

type GenerateEnhancedBriefPayload = {
  lookbackHours?: number;
  minArticles?: number;
  sections?: SectionConfig[];
  enableResearch?: boolean;
  maxResearchQueries?: number;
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
    const sections = payload.sections ?? DEFAULT_SECTIONS;
    const enableResearch = payload.enableResearch ?? true;
    const maxResearchQueries = payload.maxResearchQueries ?? 5;

    logger.info("Starting enhanced brief generation", {
      lookbackHours,
      minArticles,
      sectionCount: sections.length,
      enableResearch,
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

    if (processedArticles.length < minArticles) {
      throw new Error(
        `Not enough articles with embeddings (${processedArticles.length}). Minimum required: ${minArticles}`
      );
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

    // Execute dynamic research if enabled
    let researchOutput: DynamicExaResearchResult | null = null;

    if (enableResearch && articlesForBrief.length >= minArticles) {
      logger.info("Executing dynamic Exa research");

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
        });

        if (result.ok) {
          researchOutput = result.output;
          logger.info("Dynamic research completed", {
            queriesExecuted: researchOutput.queries.length,
            articlesFound: researchOutput.totalArticles,
          });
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
      researchOutput?.results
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
      researchArticlesFound: researchOutput?.totalArticles,
    };
  },
});
