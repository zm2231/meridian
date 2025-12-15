import { task, logger } from "@trigger.dev/sdk";
import { getDb } from "../../lib/db";
import {
  $data_sources,
  $ingested_items,
  eq,
  gte,
  and,
  isNotNull,
  desc,
  sql,
} from "@meridian/database";
import {
  generateBriefExcerpt,
  saveBriefToDb,
  generateReportSlug,
} from "../../lib/briefGenerator";

type GenerateBriefPayload = {
  lookbackHours?: number; // Default 48
  minArticles?: number; // Default 10
};

type GenerateBriefResult = {
  reportId: number;
  slug: string;
  url: string;
  title: string;
  articlesUsed: number;
  clusterCount: number;
  totalArticles: number;
  totalSources: number;
};

/**
 * Generates an intelligence brief from recent articles and saves it to the database.
 *
 * 1. Query recent processed articles (with embeddings) from last 24-48 hours
 * 2. Cluster articles by embedding similarity
 * 3. Generate brief using Gemini 2.5 Flash
 * 4. Save to $reports table with metadata
 * 5. Return the brief URL slug
 *
 * Manually triggerable - can be scheduled for daily brief generation
 */
export const generateAndSaveBrief = task({
  id: "generate-and-save-brief",
  run: async (payload: GenerateBriefPayload): Promise<GenerateBriefResult> => {
    const db = getDb();
    const lookbackHours = payload.lookbackHours ?? 48;
    const minArticles = payload.minArticles ?? 10;

    logger.info("Starting brief generation", {
      lookbackHours,
      minArticles,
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
      lookbackHours,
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
      .limit(100); // Limit to prevent overwhelming the brief

    logger.info("Fetched articles with embeddings", {
      count: processedArticles.length,
    });

    if (processedArticles.length < minArticles) {
      throw new Error(
        `Not enough articles with embeddings (${processedArticles.length}). Minimum required: ${minArticles}`
      );
    }

    // Transform to expected type for brief generation
    const articlesForBrief = processedArticles
      .filter((a) => a.title && a.embeddingText && a.embedding)
      .map((a) => ({
        id: a.id,
        title: a.title!,
        url: a.url ?? "",
        embeddingText: a.embeddingText!,
        embedding: a.embedding as number[],
        publishedAt: a.publishedAt,
        sourceName: a.sourceName ?? "Unknown",
      }));

    // Count unique sources used
    const usedSourceIds = new Set(processedArticles.map((a) => a.dataSourceId));
    const usedSources = usedSourceIds.size;

    logger.info("Generating brief", {
      articlesForBrief: articlesForBrief.length,
      usedSources,
    });

    // Generate the brief
    const briefResult = await generateBriefExcerpt(articlesForBrief);

    logger.info("Brief generated", {
      articlesUsed: briefResult.articlesUsed,
      clusterCount: briefResult.clusterCount,
    });

    // Save to database
    const saveResult = await saveBriefToDb({
      markdown: briefResult.markdown,
      articlesUsed: briefResult.articlesUsed,
      clusterCount: briefResult.clusterCount,
      totalArticles,
      totalSources,
      usedSources,
      clusteringParams: {
        threshold: 0.65,
        topClusters: 5,
        lookbackHours,
      },
    });

    // Generate URL
    const baseUrl = process.env.FRONTEND_URL || "http://localhost:3000";
    const url = `${baseUrl}/briefs/${saveResult.slug}`;

    logger.info("Brief saved successfully", {
      reportId: saveResult.reportId,
      slug: saveResult.slug,
      url,
    });

    return {
      reportId: saveResult.reportId,
      slug: saveResult.slug,
      url,
      title: saveResult.title,
      articlesUsed: briefResult.articlesUsed,
      clusterCount: briefResult.clusterCount,
      totalArticles,
      totalSources,
    };
  },
});
