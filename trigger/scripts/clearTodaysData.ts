/**
 * Clear today's reports and research articles
 * Run with: pnpm dlx tsx trigger/scripts/clearTodaysData.ts
 */

import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { gte } from "drizzle-orm";
import { $reports, $research_articles } from "@meridian/database";

async function main() {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const db = drizzle(pool);

  // Get today's start (midnight)
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  console.log("Clearing data from:", today.toISOString());

  // Delete today's reports
  const deletedReports = await db
    .delete($reports)
    .where(gte($reports.createdAt, today))
    .returning({ id: $reports.id, title: $reports.title });

  console.log("Deleted reports:", deletedReports.length);
  deletedReports.forEach((r) => console.log("  -", r.title));

  // Delete today's research articles
  const deletedArticles = await db
    .delete($research_articles)
    .where(gte($research_articles.created_at, today))
    .returning({ id: $research_articles.id, query: $research_articles.query });

  console.log("Deleted research articles:", deletedArticles.length);

  await pool.end();
  console.log("\n✅ Data cleared! Ready for fresh brief generation.");
}

main().catch(console.error);
