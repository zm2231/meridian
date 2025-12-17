import { schedules, logger } from "@trigger.dev/sdk";
import { getDb } from "../../lib/db";
import { $data_sources, lte, isNotNull, sql } from "@meridian/database";
import { ingestSingleSource } from "./ingestSingleSource";

/**
 * Scheduled task that checks for RSS sources due for ingestion
 * Runs every 15 minutes and triggers individual source ingestion tasks
 */
export const ingestAllSources = schedules.task({
  id: "ingest-all-sources",
  cron: "*/15 * * * *",
  run: async () => {
    const db = getDb();
    const now = new Date();

    logger.info("Checking for sources due for ingestion", { timestamp: now });

    // Find all sources where lastChecked + scrape_frequency_minutes <= now
    // This means the source is due for checking
    const nowIso = now.toISOString();
    const sourcesToCheck = await db
      .select({
        id: $data_sources.id,
        name: $data_sources.name,
        scrapeFrequencyMinutes: $data_sources.scrape_frequency_minutes,
        lastChecked: $data_sources.lastChecked,
      })
      .from($data_sources)
      .where(
        sql`(
          ${$data_sources.lastChecked} IS NULL
          OR ${$data_sources.lastChecked} + (${$data_sources.scrape_frequency_minutes} * interval '1 minute') <= ${nowIso}::timestamptz
        )`
      );

    logger.info("Found sources to ingest", { count: sourcesToCheck.length });

    if (sourcesToCheck.length === 0) {
      return { processed: 0, succeeded: 0, failed: 0 };
    }

    // Batch trigger individual source ingestion tasks
    const results = await ingestSingleSource.batchTriggerAndWait(
      sourcesToCheck.map((source) => ({
        payload: { dataSourceId: source.id },
      }))
    );

    const succeeded = results.runs.filter((r) => r.ok).length;
    const failed = results.runs.filter((r) => !r.ok).length;

    logger.info("Ingestion batch complete", {
      total: sourcesToCheck.length,
      succeeded,
      failed,
    });

    return {
      processed: sourcesToCheck.length,
      succeeded,
      failed,
    };
  },
});
