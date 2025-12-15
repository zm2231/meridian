import Exa from "exa-js";
import { logger } from "@trigger.dev/sdk";
import type { ExaSourceConfigV1Type } from "@meridian/database";

export type ExaSearchResult = {
  url: string;
  title: string;
  text: string;
  publishedDate: string | null;
  author: string | null;
};

/**
 * Calculate date N days ago in ISO format
 */
function getDateDaysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString().split("T")[0]; // YYYY-MM-DD format
}

/**
 * Search Exa API with the given configuration
 */
export async function searchExa(
  config: ExaSourceConfigV1Type
): Promise<ExaSearchResult[]> {
  const apiKey = process.env.EXA_API_KEY;

  if (!apiKey) {
    throw new Error("EXA_API_KEY environment variable is not set");
  }

  const exa = new Exa(apiKey);

  logger.info("Searching Exa API", {
    query: config.query,
    numResults: config.num_results,
    daysBack: config.days_back,
    useAutoprompt: config.use_autoprompt,
  });

  const startPublishedDate = getDateDaysAgo(config.days_back);

  const searchOptions: Parameters<typeof exa.searchAndContents>[1] = {
    numResults: config.num_results,
    startPublishedDate,
    useAutoprompt: config.use_autoprompt,
    text: {
      maxCharacters: 5000,
    },
  };

  if (config.include_domains && config.include_domains.length > 0) {
    searchOptions.includeDomains = config.include_domains;
  }

  if (config.exclude_domains && config.exclude_domains.length > 0) {
    searchOptions.excludeDomains = config.exclude_domains;
  }

  const response = await exa.searchAndContents(config.query, searchOptions);

  logger.info("Exa API search complete", {
    resultsCount: response.results.length,
  });

  return response.results.map((result) => ({
    url: result.url,
    title: result.title ?? "",
    text: result.text ?? "",
    publishedDate: result.publishedDate ?? null,
    author: result.author ?? null,
  }));
}
