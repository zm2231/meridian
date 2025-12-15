import { task, logger } from "@trigger.dev/sdk/v3";
import { getDb } from "../../lib/db";
import { uploadToR2 } from "../../lib/storage";
import { parseRSSFeed } from "../../lib/parsers";
import { getRandomUserAgent } from "../../lib/utils";
import {
  $data_sources,
  $ingested_items,
  eq,
  type DataSourceConfigWrapper,
} from "@meridian/database";
import { processArticleBatch } from "../articles/processArticleBatch";
import type { z } from "zod";

type IngestSingleSourcePayload = {
  dataSourceId: number;
};

/**
 * Ingests a single RSS source by fetching and parsing its feed,
 * storing raw items in R2, and inserting new articles into the database
 */
export const ingestSingleSource = task({
  id: "ingest-single-source",
  retry: {
    maxAttempts: 3,
    factor: 2,
    minTimeoutInMs: 500,
    maxTimeoutInMs: 10000,
    randomize: true,
  },
  run: async (payload: IngestSingleSourcePayload) => {
    const db = getDb();
    const { dataSourceId } = payload;

    logger.info("Starting source ingestion", { dataSourceId });

    // Fetch data source config
    const dataSource = await db.query.$data_sources.findFirst({
      where: (ds, { eq }) => eq(ds.id, dataSourceId),
    });

    if (!dataSource) {
      logger.warn("Data source not found", { dataSourceId });
      return { status: "not_found", dataSourceId };
    }

    const config = dataSource.config as z.infer<typeof DataSourceConfigWrapper>;
    if (config.type !== "rss") {
      logger.warn("Unsupported source type", {
        dataSourceId,
        type: config.type,
      });
      return { status: "unsupported_type", dataSourceId };
    }

    const feedUrl = config.config.url;
    logger.info("Fetching RSS feed", { dataSourceId, feedUrl });

    // Fetch RSS feed
    const response = await fetch(feedUrl, {
      headers: {
        "User-Agent": getRandomUserAgent(),
        Referer: "https://www.google.com/",
      },
    });

    if (!response.ok) {
      throw new Error(`Fetch failed: ${response.status} ${response.statusText}`);
    }

    const feedText = await response.text();

    // Parse RSS feed
    const parseResult = await parseRSSFeed(feedText);
    if (parseResult.isErr()) {
      throw new Error(`Parse failed: ${parseResult.error.message}`);
    }

    const articles = parseResult.value;
    logger.info("Parsed articles from feed", {
      dataSourceId,
      count: articles.length,
    });

    if (articles.length === 0) {
      await updateLastChecked(db, dataSourceId);
      return { status: "success", dataSourceId, articlesFound: 0, newArticles: 0 };
    }

    // Store raw data in R2 and prepare DB inserts
    const now = Date.now();
    const articlesToInsert = [];

    for (const article of articles) {
      const itemId = article.id || article.link;
      const r2Key = `raw_items/${dataSourceId}/${encodeURIComponent(itemId)}_${now}.json`;

      // Store in R2
      await uploadToR2(r2Key, JSON.stringify(article), "application/json");

      articlesToInsert.push({
        data_source_id: dataSourceId,
        item_id_from_source: itemId,
        raw_data_r2_key: r2Key,
        url_to_original: article.link,
        published_at: article.pubDate,
        display_title: article.title,
        status: "NEW" as const,
        ingested_at: new Date(now),
      });
    }

    // Batch insert with conflict handling
    const insertedRows = await db
      .insert($ingested_items)
      .values(articlesToInsert)
      .onConflictDoNothing({
        target: [$ingested_items.data_source_id, $ingested_items.item_id_from_source],
      })
      .returning({ id: $ingested_items.id });

    logger.info("Inserted new articles", {
      dataSourceId,
      attempted: articlesToInsert.length,
      inserted: insertedRows.length,
    });

    // Trigger article processing for new items
    if (insertedRows.length > 0) {
      const articleIds = insertedRows.map((r) => r.id);

      // Batch into chunks of 96 (matching current behavior)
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
      articlesFound: articles.length,
      newArticles: insertedRows.length,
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
