/**
 * Direct test of research query generation (bypasses Trigger.dev)
 *
 * Usage:
 *   set -a && source .env.trigger && set +a && pnpm dlx tsx trigger/scripts/testResearchQuery.ts
 */

import { generateResearchQueries } from "../lib/mastra/agents/researchAgent";
import type { ClusterSummary } from "../lib/mastra";

const testClusters: ClusterSummary[] = [
  {
    title: "AI and Machine Learning Developments",
    articleCount: 5,
    sources: ["TechCrunch", "Wired", "The Verge"],
    topics: ["AI", "machine learning", "startups"],
    geography: "US",
    embeddingTextSample:
      "OpenAI has announced a new model with improved reasoning capabilities. The technology industry continues to invest heavily in artificial intelligence research and development.",
  },
  {
    title: "Startup Funding News",
    articleCount: 3,
    sources: ["TechCrunch", "VentureBeat"],
    topics: ["startups", "funding", "venture capital"],
    geography: "Global",
    embeddingTextSample:
      "Series B funding rounds are becoming larger as investors seek to back promising AI startups. The venture capital market shows signs of recovery.",
  },
];

const testUserProfile = {
  work: {
    industry: "Technology",
    role: "Engineer",
  },
  interests: {
    topics: ["AI", "startups"],
  },
  focusQuery: "What's happening in AI?",
};

async function main() {
  console.log("Testing research query generation directly...\n");
  console.log("GOOGLE_GENERATIVE_AI_API_KEY:", process.env.GOOGLE_GENERATIVE_AI_API_KEY ? "Set (redacted)" : "NOT SET");
  console.log("\nTest clusters:", JSON.stringify(testClusters, null, 2));
  console.log("\nUser profile:", JSON.stringify(testUserProfile, null, 2));
  console.log("\n---\n");

  try {
    console.log("Calling generateResearchQueries...");
    const startTime = Date.now();

    const queries = await generateResearchQueries(testClusters, testUserProfile);

    const duration = Date.now() - startTime;
    console.log(`\nCompleted in ${duration}ms`);
    console.log(`\nGenerated ${queries.length} queries:`);
    console.log(JSON.stringify(queries, null, 2));
  } catch (error) {
    console.error("\nError generating research queries:");
    console.error("Message:", error instanceof Error ? error.message : String(error));
    console.error("Stack:", error instanceof Error ? error.stack : undefined);
  }
}

main();
