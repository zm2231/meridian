import { task, logger, AbortTaskRunError } from "@trigger.dev/sdk/v3";
import { getDb } from "../../lib/db";
import {
  getArticleWithBrowser,
  getArticleWithFetch,
} from "../../lib/articleFetchers";
import { $ingested_items, eq } from "@meridian/database";

export type FetchArticlePayload = {
  articleId: number;
  url: string;
  requiresBrowser: boolean;
};

export type FetchArticleResult = {
  articleId: number;
  title: string;
  content: string;
  url: string;
  usedBrowser: boolean;
  publishedTime?: string;
};

/**
 * Fetches article content from a URL
 * Tries simple fetch first, falls back to browser rendering if needed
 */
export const fetchArticle = task({
  id: "fetch-article",
  queue: {
    name: "article-fetch",
    concurrencyLimit: 8,
  },
  retry: {
    maxAttempts: 3,
    factor: 2,
    minTimeoutInMs: 2000,
    maxTimeoutInMs: 30000,
    randomize: true,
  },
  run: async (payload: FetchArticlePayload): Promise<FetchArticleResult> => {
    const { articleId, url, requiresBrowser } = payload;
    const db = getDb();

    logger.info("Fetching article", { articleId, url, requiresBrowser });

    // Skip PDFs immediately
    if (url.toLowerCase().endsWith(".pdf")) {
      await db
        .update($ingested_items)
        .set({
          status: "SKIPPED_PDF",
          processed_at: new Date(),
          fail_reason: "PDF article - cannot process",
        })
        .where(eq($ingested_items.id, articleId));

      throw new AbortTaskRunError("PDF article - skipping");
    }

    // Try simple fetch first (unless browser required)
    if (!requiresBrowser) {
      const fetchResult = await getArticleWithFetch(url);
      if (fetchResult.isOk()) {
        logger.info("Simple fetch succeeded", { articleId });
        return {
          articleId,
          title: fetchResult.value.title,
          content: fetchResult.value.text,
          url,
          usedBrowser: false,
          publishedTime: fetchResult.value.publishedTime,
        };
      }
      logger.info("Simple fetch failed, falling back to browser", {
        articleId,
        error: fetchResult.error,
      });
    }

    // Browser rendering fallback
    const browserResult = await getArticleWithBrowser(url);
    if (browserResult.isErr()) {
      // Mark article as failed
      await db
        .update($ingested_items)
        .set({
          status: "FAILED_RENDER",
          processed_at: new Date(),
          fail_reason: `Browser render failed: ${JSON.stringify(browserResult.error)}`,
        })
        .where(eq($ingested_items.id, articleId));

      throw new Error(
        `Failed to fetch article: ${JSON.stringify(browserResult.error)}`
      );
    }

    logger.info("Browser fetch succeeded", { articleId });
    return {
      articleId,
      title: browserResult.value.title,
      content: browserResult.value.text,
      url,
      usedBrowser: true,
      publishedTime: browserResult.value.publishedTime,
    };
  },
});
