/**
 * Seed Premium RSS Sources
 *
 * This script adds high-quality news sources across multiple categories.
 * Run with: pnpm dlx tsx trigger/scripts/seedPremiumSources.ts
 *
 * Sources are curated based on research into top newsletters (Axios, Politico,
 * Morning Brew) and international news coverage best practices.
 */

import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { $data_sources, $publishers } from "@meridian/database";
import type { DataSourceConfigWrapper } from "@meridian/database";
import { z } from "zod";

// Premium RSS sources by category
const PREMIUM_SOURCES: {
  category: string;
  sources: {
    name: string;
    url: string;
    publisher?: string;
    paywall?: boolean;
  }[];
}[] = [
  {
    category: "Breaking News",
    sources: [
      {
        name: "Reuters Business",
        url: "https://feeds.reuters.com/reuters/businessNews",
        publisher: "Reuters",
      },
      {
        name: "AP News Top Stories",
        url: "https://rsshub.app/apnews/topics/apf-topnews",
        publisher: "Associated Press",
      },
      {
        name: "Axios",
        url: "https://api.axios.com/feed/",
        publisher: "Axios",
      },
      {
        name: "Politico Playbook",
        url: "https://rss.politico.com/playbook.xml",
        publisher: "Politico",
      },
    ],
  },
  {
    category: "US Politics & Policy",
    sources: [
      {
        name: "WSJ Politics",
        url: "https://feeds.a.dj.com/rss/RSSWorldNews.xml",
        publisher: "Wall Street Journal",
        paywall: true,
      },
      {
        name: "Politico Politics",
        url: "https://rss.politico.com/politics-news.xml",
        publisher: "Politico",
      },
      {
        name: "Axios Politics",
        url: "https://api.axios.com/feed/politics",
        publisher: "Axios",
      },
    ],
  },
  {
    category: "Europe & EU",
    sources: [
      {
        name: "Politico Europe",
        url: "https://www.politico.eu/feed/",
        publisher: "Politico Europe",
      },
      {
        name: "FT Europe",
        url: "https://www.ft.com/world/europe?format=rss",
        publisher: "Financial Times",
        paywall: true,
      },
      {
        name: "The Guardian Europe",
        url: "https://www.theguardian.com/world/europe-news/rss",
        publisher: "The Guardian",
      },
    ],
  },
  {
    category: "Asia Pacific",
    sources: [
      {
        name: "Nikkei Asia",
        url: "https://asia.nikkei.com/rss/feed/nar",
        publisher: "Nikkei",
        paywall: true,
      },
      {
        name: "South China Morning Post",
        url: "https://www.scmp.com/rss/91/feed",
        publisher: "SCMP",
      },
      {
        name: "Foreign Policy China Brief",
        url: "https://foreignpolicy.com/category/china-brief/feed/",
        publisher: "Foreign Policy",
      },
    ],
  },
  {
    category: "Technology & AI",
    sources: [
      {
        name: "Axios Technology",
        url: "https://api.axios.com/feed/technology",
        publisher: "Axios",
      },
      {
        name: "TechCrunch AI",
        url: "https://techcrunch.com/category/artificial-intelligence/feed/",
        publisher: "TechCrunch",
      },
      {
        name: "Ars Technica",
        url: "https://feeds.arstechnica.com/arstechnica/index",
        publisher: "Ars Technica",
      },
      {
        name: "The Verge",
        url: "https://www.theverge.com/rss/index.xml",
        publisher: "The Verge",
      },
    ],
  },
  {
    category: "Geopolitics & International",
    sources: [
      {
        name: "Foreign Affairs",
        url: "https://www.foreignaffairs.com/rss.xml",
        publisher: "Foreign Affairs",
      },
      {
        name: "Foreign Policy",
        url: "https://foreignpolicy.com/feed/",
        publisher: "Foreign Policy",
      },
      {
        name: "The Economist World",
        url: "https://www.economist.com/the-world-this-week/rss.xml",
        publisher: "The Economist",
        paywall: true,
      },
      {
        name: "Council on Foreign Relations",
        url: "https://www.cfr.org/rss.xml",
        publisher: "CFR",
      },
    ],
  },
  {
    category: "Markets & Economics",
    sources: [
      {
        name: "FT Markets",
        url: "https://www.ft.com/markets?format=rss",
        publisher: "Financial Times",
        paywall: true,
      },
      {
        name: "Bloomberg Economics",
        url: "https://feeds.bloomberg.com/economics/news.rss",
        publisher: "Bloomberg",
      },
      {
        name: "Economist Finance",
        url: "https://www.economist.com/finance-and-economics/rss.xml",
        publisher: "The Economist",
        paywall: true,
      },
      {
        name: "CNBC Markets",
        url: "https://www.cnbc.com/id/10000664/device/rss/rss.html",
        publisher: "CNBC",
      },
    ],
  },
];

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL environment variable is required");
    process.exit(1);
  }

  const pool = new pg.Pool({ connectionString });
  const db = drizzle(pool);

  console.log("🚀 Starting premium sources seed...\n");

  // Track publishers we've created
  const publisherCache = new Map<string, number>();

  let totalAdded = 0;
  let totalSkipped = 0;

  for (const category of PREMIUM_SOURCES) {
    console.log(`\n📂 Category: ${category.category}`);
    console.log("-".repeat(40));

    for (const source of category.sources) {
      try {
        // Check if source already exists (by URL)
        const existing = await db
          .select()
          .from($data_sources)
          .limit(1)
          .then((rows) =>
            rows.find((r) => {
              const config = r.config as { config?: { url?: string } };
              return config?.config?.url === source.url;
            })
          );

        if (existing) {
          console.log(`  ⏭️  ${source.name} (already exists)`);
          totalSkipped++;
          continue;
        }

        // Get or create publisher
        let publisherId: number | undefined;
        if (source.publisher) {
          if (publisherCache.has(source.publisher)) {
            publisherId = publisherCache.get(source.publisher);
          } else {
            // Check if publisher exists
            const [existingPublisher] = await db
              .select()
              .from($publishers)
              .where((p) => p.name === source.publisher)
              .limit(1);

            if (existingPublisher) {
              publisherId = existingPublisher.id;
            } else {
              // Create publisher
              const [newPublisher] = await db
                .insert($publishers)
                .values({ name: source.publisher })
                .returning();
              publisherId = newPublisher.id;
            }
            publisherCache.set(source.publisher, publisherId);
          }
        }

        // Insert the source
        await db.insert($data_sources).values({
          name: source.name,
          source_type: "RSS",
          config: {
            source_type: "RSS",
            config: {
              config_schema_version: "1.0",
              url: source.url,
              rss_paywall: source.paywall ?? false,
            },
          } satisfies z.infer<typeof DataSourceConfigWrapper>,
          publisher_id: publisherId,
          scrape_frequency_minutes: 120, // 2 hours for premium sources
        });

        console.log(`  ✅ ${source.name}`);
        totalAdded++;
      } catch (error) {
        console.error(`  ❌ ${source.name}: ${error}`);
      }
    }
  }

  console.log("\n" + "=".repeat(40));
  console.log(`✅ Added: ${totalAdded} sources`);
  console.log(`⏭️  Skipped: ${totalSkipped} sources (already exist)`);
  console.log("=".repeat(40));

  await pool.end();
  console.log("\n🎉 Seed complete!");
}

main().catch(console.error);
