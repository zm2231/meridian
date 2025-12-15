import { task, logger } from "@trigger.dev/sdk";
import { getDb } from "../../lib/db";
import { uploadToR2 } from "../../lib/storage";
import { searchExa } from "../../lib/exaClient";
import {
  $data_sources,
  $ingested_items,
  eq,
  type DataSourceConfigWrapperType,
} from "@meridian/database";
import { processArticleBatch } from "../articles/processArticleBatch";

type IngestExaSourcePayload = {
  dataSourceId: number;
};

/**
 * Ingests articles from an Exa API source by searching and storing results,
 * then triggering article processing for new items.
 */
export const ingestExaSource = task({
  id: "ingest-exa-source",
  retry: {
    maxAttempts: 3,
    factor: 2,
    minTimeoutInMs: 500,
    maxTimeoutInMs: 10000,
    randomize: true,
  },
  run: async (payload: IngestExaSourcePayload) => {
    const db = getDb();
    const { dataSourceId } = payload;

    logger.info("Starting Exa source ingestion", { dataSourceId });

    // Fetch data source config
    const dataSource = await db.query.$data_sources.findFirst({
      where: (ds, { eq }) => eq(ds.id, dataSourceId),
    });

    if (!dataSource) {
      logger.warn("Data source not found", { dataSourceId });
      return { status: "not_found", dataSourceId };
    }

    const config = dataSource.config as DataSourceConfigWrapperType;
    if (config.source_type !== "EXA") {
      logger.warn("Not an Exa source", {
        dataSourceId,
        type: config.source_type,
      });
      return { status: "wrong_source_type", dataSourceId };
    }

    logger.info("Searching Exa", {
      dataSourceId,
      query: config.config.query,
    });

    // Search Exa API
    const results = await searchExa(config.config);

    logger.info("Exa search returned results", {
      dataSourceId,
      count: results.length,
    });

    if (results.length === 0) {
      await updateLastChecked(db, dataSourceId);
      return { status: "success", dataSourceId, articlesFound: 0, newArticles: 0 };
    }

    // Store raw data in R2 and prepare DB inserts
    const now = Date.now();
    const articlesToInsert = [];

    for (const result of results) {
      // Use URL as the unique identifier from source
      const itemId = result.url;
      const r2Key = `raw_items/${dataSourceId}/${encodeURIComponent(itemId)}_${now}.json`;

      // Store raw result in R2
      await uploadToR2(r2Key, JSON.stringify(result), "application/json");

      // Parse published date
      let publishedAt: Date | null = null;
      if (result.publishedDate) {
        publishedAt = new Date(result.publishedDate);
        if (isNaN(publishedAt.getTime())) {
          publishedAt = null;
        }
      }

      articlesToInsert.push({
        data_source_id: dataSourceId,
        item_id_from_source: itemId,
        raw_data_r2_key: r2Key,
        url_to_original: result.url,
        published_at: publishedAt,
        display_title: result.title || null,
        content_body_text: result.text || null, // Exa provides text directly
        status: "NEW" as const,
        ingested_at: new Date(now),
      });
    }

    // Batch insert with conflict handling
    const insertedRows = await db
      .insert($ingested_items)
      .values(articlesToInsert)
      .onConflictDoNothing()
      .returning({ id: $ingested_items.id });

    logger.info("Inserted new articles from Exa", {
      dataSourceId,
      attempted: articlesToInsert.length,
      inserted: insertedRows.length,
    });

    // Trigger article processing for new items
    if (insertedRows.length > 0) {
      const articleIds = insertedRows.map((r) => r.id);

      // Batch into chunks of 96 (matching RSS behavior)
      for (let i = 0; i < articleIds.length; i += 96) {
        const chunk = articleIds.slice(i, i + 96);
        await processArticleBatch.trigger({ articleIds: chunk });
      }

      logger.info("Triggered article processing", {
        dataSourceId,
        articleCount: articleIds.length,
        batches: Math.ceil(articleIds.length / 96),
      });
    }

    // Update lastChecked
    await updateLastChecked(db, dataSourceId);

    return {
      status: "success",
      dataSourceId,
      articlesFound: results.length,
      newArticles: insertedRows.length,
      newArticleIds: insertedRows.map((r) => r.id),
    };
  },
});

async function updateLastChecked(
  db: ReturnType<typeof getDb>,
  dataSourceId: number
) {
  await db
    .update($data_sources)
    .set({ lastChecked: new Date() })
    .where(eq($data_sources.id, dataSourceId));
}
