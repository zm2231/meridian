import { task, logger } from "@trigger.dev/sdk";
import { getDb } from "../../lib/db";
import {
  $data_sources,
  $ingested_items,
  eq,
  gte,
  inArray,
  desc,
  sql,
  and,
  isNotNull,
} from "@meridian/database";
import { ingestSingleSource } from "../rss/ingestSingleSource";
import { processArticleBatch } from "../articles/processArticleBatch";
import { generateBriefExcerpt } from "../../lib/briefGenerator";

type TestMiniPipelinePayload = {
  sourceCount?: number; // Number of sources to test (default 3)
  sourceIds?: number[]; // Specific source IDs to test (overrides sourceCount)
};

type TestMiniPipelineResult = {
  sourcesIngested: number;
  sourcesSucceeded: number;
  sourcesFailed: number;
  articlesFound: number;
  articlesProcessed: number;
  briefGenerated: boolean;
  brief?: string;
  errors: string[];
  summary: string;
};

/**
 * Test task that runs a mini version of the full news pipeline:
 * 1. Selects 2-3 data sources from DB (or accepts specific IDs)
 * 2. Ingests their RSS feeds
 * 3. Processes resulting articles (fetch, analyze, embed)
 * 4. Generates a sample brief excerpt
 * 5. Returns detailed results for verification
 *
 * Manually triggerable - not scheduled
 */
export const testMiniPipeline = task({
  id: "test-mini-pipeline",
  run: async (
    payload: TestMiniPipelinePayload
  ): Promise<TestMiniPipelineResult> => {
    const db = getDb();
    const errors: string[] = [];
    const sourceCount = payload.sourceCount ?? 3;

    logger.info("Starting mini pipeline test", {
      sourceCount,
      sourceIds: payload.sourceIds,
    });

    // Step 1: Select data sources
    let sourceIds: number[];

    if (payload.sourceIds && payload.sourceIds.length > 0) {
      sourceIds = payload.sourceIds;
      logger.info("Using provided source IDs", { sourceIds });
    } else {
      // Select random sources that haven't been checked recently
      const sources = await db
        .select({ id: $data_sources.id, name: $data_sources.name })
        .from($data_sources)
        .where(sql`${$data_sources.config}->>'type' = 'rss'`)
        .orderBy(sql`RANDOM()`)
        .limit(sourceCount);

      sourceIds = sources.map((s) => s.id);
      logger.info("Selected random sources", {
        sourceIds,
        names: sources.map((s) => s.name),
      });
    }

    if (sourceIds.length === 0) {
      return {
        sourcesIngested: 0,
        sourcesSucceeded: 0,
        sourcesFailed: 0,
        articlesFound: 0,
        articlesProcessed: 0,
        briefGenerated: false,
        errors: ["No sources found to test"],
        summary: "No sources available for testing",
      };
    }

    // Step 2: Ingest RSS feeds
    logger.info("Ingesting RSS sources", { count: sourceIds.length });

    const ingestResults = await ingestSingleSource.batchTriggerAndWait(
      sourceIds.map((id) => ({ payload: { dataSourceId: id } }))
    );

    const sourcesSucceeded = ingestResults.runs.filter((r) => r.ok).length;
    const sourcesFailed = ingestResults.runs.filter((r) => !r.ok).length;

    // Collect new article IDs from successful ingestions
    const newArticleIds: number[] = [];
    for (const run of ingestResults.runs) {
      if (run.ok && run.output?.newArticleIds) {
        newArticleIds.push(...run.output.newArticleIds);
      }
      if (!run.ok) {
        errors.push(`Source ingestion failed: ${JSON.stringify(run.error)}`);
      }
    }

    logger.info("Ingestion complete", {
      sourcesSucceeded,
      sourcesFailed,
      newArticles: newArticleIds.length,
    });

    if (newArticleIds.length === 0) {
      // Try to find recently ingested articles from these sources
      const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const recentArticles = await db
        .select({ id: $ingested_items.id })
        .from($ingested_items)
        .where(
          and(
            inArray($ingested_items.data_source_id, sourceIds),
            gte($ingested_items.ingested_at, oneDayAgo)
          )
        )
        .orderBy(desc($ingested_items.ingested_at))
        .limit(20);

      if (recentArticles.length > 0) {
        newArticleIds.push(...recentArticles.map((a) => a.id));
        logger.info("Found recent articles from these sources", {
          count: recentArticles.length,
        });
      }
    }

    if (newArticleIds.length === 0) {
      return {
        sourcesIngested: sourceIds.length,
        sourcesSucceeded,
        sourcesFailed,
        articlesFound: 0,
        articlesProcessed: 0,
        briefGenerated: false,
        errors,
        summary: `Ingested ${sourcesSucceeded}/${sourceIds.length} sources, but no new articles found`,
      };
    }

    // Step 3: Process articles (limit to 10 for testing)
    const articlesToProcess = newArticleIds.slice(0, 10);
    logger.info("Processing articles", { count: articlesToProcess.length });

    let articlesProcessed = 0;
    try {
      const processResult = await processArticleBatch.triggerAndWait({
        articleIds: articlesToProcess,
      });

      if (processResult.ok) {
        articlesProcessed = processResult.output.analyzed ?? 0;
        logger.info("Article processing complete", {
          processed: processResult.output.processed,
          analyzed: processResult.output.analyzed,
          failed: processResult.output.failed,
        });
      } else {
        errors.push(`Article processing failed: ${JSON.stringify(processResult.error)}`);
      }
    } catch (err) {
      errors.push(`Article processing error: ${err}`);
      logger.error("Article processing error", { error: err });
    }

    // Step 4: Generate brief from processed articles
    logger.info("Generating brief excerpt");

    // Fetch processed articles with embeddings
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const processedArticles = await db
      .select({
        id: $ingested_items.id,
        title: $ingested_items.display_title,
        url: $ingested_items.url_to_original,
        embeddingText: $ingested_items.embedding_text,
        embedding: $ingested_items.embedding,
        publishedAt: $ingested_items.published_at,
        sourceName: $data_sources.name,
      })
      .from($ingested_items)
      .innerJoin($data_sources, eq($ingested_items.data_source_id, $data_sources.id))
      .where(
        and(
          inArray($ingested_items.data_source_id, sourceIds),
          isNotNull($ingested_items.embedding),
          isNotNull($ingested_items.embedding_text),
          gte($ingested_items.ingested_at, twoDaysAgo)
        )
      )
      .orderBy(desc($ingested_items.ingested_at))
      .limit(30);

    let brief: string | undefined;
    let briefGenerated = false;

    if (processedArticles.length > 0) {
      try {
        // Transform to expected type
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

        if (articlesForBrief.length > 0) {
          const briefResult = await generateBriefExcerpt(articlesForBrief);
          brief = briefResult.markdown;
          briefGenerated = true;

          logger.info("Brief generated", {
            articlesUsed: briefResult.articlesUsed,
            clusterCount: briefResult.clusterCount,
          });
        } else {
          errors.push("No articles with valid embeddings for brief generation");
        }
      } catch (err) {
        errors.push(`Brief generation error: ${err}`);
        logger.error("Brief generation error", { error: err });
      }
    } else {
      errors.push("No processed articles found for brief generation");
    }

    // Build summary
    const summary = [
      `Sources: ${sourcesSucceeded}/${sourceIds.length} succeeded`,
      `Articles found: ${newArticleIds.length}`,
      `Articles processed: ${articlesProcessed}`,
      `Brief: ${briefGenerated ? "Generated successfully" : "Not generated"}`,
      errors.length > 0 ? `Errors: ${errors.length}` : null,
    ]
      .filter(Boolean)
      .join(" | ");

    logger.info("Mini pipeline test complete", { summary });

    return {
      sourcesIngested: sourceIds.length,
      sourcesSucceeded,
      sourcesFailed,
      articlesFound: newArticleIds.length,
      articlesProcessed,
      briefGenerated,
      brief,
      errors,
      summary,
    };
  },
});
