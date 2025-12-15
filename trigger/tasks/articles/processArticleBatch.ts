import { task, logger, wait } from "@trigger.dev/sdk/v3";
import { getDb } from "../../lib/db";
import { groupByDomain } from "../../lib/utils";
import {
  $data_sources,
  $ingested_items,
  and,
  eq,
  gte,
  inArray,
  isNull,
  type DataSourceConfigWrapper,
} from "@meridian/database";
import { fetchArticle, type FetchArticleResult } from "./fetchArticle";
import { analyzeArticle } from "./analyzeArticle";
import type { z } from "zod";

type ProcessArticleBatchPayload = {
  articleIds: number[];
};

type ArticleToProcess = {
  id: number;
  url: string;
  title: string | null;
  publishedAt: Date | null;
  sourceType: "RSS";
  config: z.infer<typeof DataSourceConfigWrapper>;
};

/**
 * Coordinates batch processing of articles
 * Groups by domain for rate limiting, then fetches and analyzes
 */
export const processArticleBatch = task({
  id: "process-article-batch",
  run: async (payload: ProcessArticleBatchPayload) => {
    const db = getDb();
    const { articleIds } = payload;

    logger.info("Processing article batch", { count: articleIds.length });

    // Fetch article details from DB
    const articles = await db
      .select({
        id: $ingested_items.id,
        url: $ingested_items.url_to_original,
        title: $ingested_items.display_title,
        publishedAt: $ingested_items.published_at,
        sourceType: $data_sources.source_type,
        config: $data_sources.config,
      })
      .from($ingested_items)
      .innerJoin(
        $data_sources,
        eq($ingested_items.data_source_id, $data_sources.id)
      )
      .where(
        and(
          isNull($ingested_items.processed_at),
          gte(
            $ingested_items.published_at,
            new Date(Date.now() - 48 * 60 * 60 * 1000)
          ),
          isNull($ingested_items.fail_reason),
          inArray($ingested_items.id, articleIds)
        )
      );

    if (articles.length === 0) {
      logger.info("No articles to process after filtering");
      return { processed: 0, fetched: 0, analyzed: 0, failed: 0 };
    }

    logger.info("Found articles to process", { count: articles.length });

    // Cast to proper type
    const typedArticles = articles as ArticleToProcess[];

    // Group by domain for rate limiting
    const byDomain = groupByDomain(typedArticles);
    const fetchResults: Array<{
      articleId: number;
      ok: boolean;
      result?: FetchArticleResult;
      error?: unknown;
    }> = [];

    // Process domains with staggered timing
    for (const [domain, domainArticles] of Object.entries(byDomain)) {
      logger.info("Processing domain", {
        domain,
        articleCount: domainArticles.length,
      });

      // Batch trigger fetch tasks for this domain
      const batchResult = await fetchArticle.batchTriggerAndWait(
        domainArticles.map((article) => ({
          payload: {
            articleId: article.id,
            url: article.url,
            requiresBrowser:
              article.config.type === "rss" &&
              article.config.config.rss_paywall === true,
          },
        }))
      );

      // Collect results
      for (const run of batchResult.runs) {
        if (run.ok) {
          fetchResults.push({
            articleId: run.output.articleId,
            ok: true,
            result: run.output,
          });
        } else {
          fetchResults.push({
            articleId: run.payload.articleId,
            ok: false,
            error: run.error,
          });
        }
      }

      // Domain cooldown between batches (5 seconds)
      await wait.for({ seconds: 5 });
    }

    // Process successful fetches for AI analysis
    const successfulFetches = fetchResults.filter(
      (r): r is { articleId: number; ok: true; result: FetchArticleResult } =>
        r.ok && r.result !== undefined
    );

    logger.info("Fetch phase complete", {
      total: articles.length,
      succeeded: successfulFetches.length,
      failed: fetchResults.filter((r) => !r.ok).length,
    });

    if (successfulFetches.length === 0) {
      return {
        processed: articles.length,
        fetched: 0,
        analyzed: 0,
        failed: fetchResults.filter((r) => !r.ok).length,
      };
    }

    // Batch trigger analysis tasks
    const analysisResults = await analyzeArticle.batchTriggerAndWait(
      successfulFetches.map((r) => ({
        payload: {
          articleId: r.result.articleId,
          title: r.result.title,
          url: r.result.url,
          content: r.result.content,
          usedBrowser: r.result.usedBrowser,
          publishedTime: r.result.publishedTime,
        },
      }))
    );

    const analyzedCount = analysisResults.runs.filter((r) => r.ok).length;
    const analysisFailedCount = analysisResults.runs.filter((r) => !r.ok).length;

    logger.info("Batch processing complete", {
      processed: articles.length,
      fetched: successfulFetches.length,
      analyzed: analyzedCount,
      analysisFailed: analysisFailedCount,
      fetchFailed: fetchResults.filter((r) => !r.ok).length,
    });

    return {
      processed: articles.length,
      fetched: successfulFetches.length,
      analyzed: analyzedCount,
      failed:
        fetchResults.filter((r) => !r.ok).length + analysisFailedCount,
    };
  },
});
