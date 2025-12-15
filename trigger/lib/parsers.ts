import { Readability } from "@mozilla/readability";
import { XMLParser } from "fast-xml-parser";
import { parseHTML } from "linkedom";
import { Result, err, ok } from "neverthrow";
import { z } from "zod";

const rssFeedSchema = z.object({
  title: z.string().min(1),
  link: z.string(),
  id: z.string(),
  pubDate: z.date().nullable(),
});

export type RSSFeedItem = z.infer<typeof rssFeedSchema>;

function cleanString(text: string) {
  return text
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .replace(/\s+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function cleanUrl(url: string) {
  const u = new URL(url);
  const paramsToRemove = [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
    "fbclid",
    "gclid",
  ];
  for (const param of paramsToRemove) {
    u.searchParams.delete(param);
  }
  return u.toString();
}

export async function parseRSSFeed(
  xml: string
): Promise<Result<RSSFeedItem[], Error>> {
  const safeParser = Result.fromThrowable(
    (xml: string) =>
      new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" }).parse(xml),
    (e) => (e instanceof Error ? e : new Error(String(e)))
  );

  const parsedXml = safeParser(xml);
  if (parsedXml.isErr()) {
    return err(new Error(`Parse error: ${parsedXml.error.message}`));
  }

  const result = parsedXml.value;

  let items =
    result.rss?.channel?.item ||
    result.feed?.entry ||
    result.item ||
    result["rdf:RDF"]?.item ||
    [];

  items = Array.isArray(items) ? items : [items];

  // biome-ignore lint/suspicious/noExplicitAny: RSS feeds have varied structures
  const properItems = items.map((item: any) => {
    let title = "";
    let link = "";
    let id = "";
    let pubDateString: string | null = null;

    if (typeof item.title === "string") {
      title = item.title;
    } else if (typeof item.title === "object" && item.title["#text"]) {
      title = item.title["#text"];
    } else {
      title = "UNKNOWN";
    }

    if (typeof item.link === "string") {
      link = item.link;
    } else if (typeof item.link === "object" && item.link["@_href"]) {
      link = item.link["@_href"];
    } else if (typeof item.guid === "string") {
      link = item.guid;
    } else {
      link = "UNKNOWN";
    }

    if (typeof item.guid === "string") {
      id = item.guid;
    } else if (typeof item.guid === "object" && item.guid["#text"]) {
      id = item.guid["#text"];
    } else {
      id = link;
    }

    if (typeof item.pubDate === "string") {
      pubDateString = item.pubDate;
    } else if (typeof item.published === "string") {
      pubDateString = item.published;
    } else if (typeof item.updated === "string") {
      pubDateString = item.updated;
    }

    let pubDate: Date | null = null;
    if (pubDateString) {
      pubDate = new Date(pubDateString);
      if (Number.isNaN(pubDate.getTime())) {
        pubDate = null;
      }
    }

    return {
      title: cleanString(title),
      link: cleanUrl(cleanString(link)),
      id: cleanString(id),
      pubDate,
    };
  });

  const parsedItems = z.array(rssFeedSchema).safeParse(properItems);
  if (parsedItems.success === false) {
    return err(new Error(`Validation error: ${parsedItems.error.message}`));
  }

  return ok(parsedItems.data);
}

export type ParsedArticle = {
  title: string;
  text: string;
  publishedTime?: string;
};

export function parseArticle(opts: {
  html: string;
}): Result<ParsedArticle, { type: string; error: Error }> {
  const safeReadability = Result.fromThrowable(
    (html: string) => new Readability(parseHTML(html).document).parse(),
    (e) => (e instanceof Error ? e : new Error(String(e)))
  );

  const articleResult = safeReadability(opts.html);
  if (articleResult.isErr()) {
    return err({ type: "READABILITY_ERROR", error: articleResult.error });
  }

  const article = articleResult.value;
  if (article === null || !article.title || !article.textContent) {
    return err({
      type: "NO_ARTICLE_FOUND",
      error: new Error("No article found"),
    });
  }

  return ok({
    title: article.title,
    text: cleanString(article.textContent),
    publishedTime: article.publishedTime || undefined,
  });
}
