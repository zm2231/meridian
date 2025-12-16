/**
 * Test script for personalized brief generation
 *
 * Usage:
 *   pnpm dlx tsx trigger/scripts/testPersonalizedBrief.ts
 *
 * Requires:
 *   - Trigger.dev dev server running (pnpm dlx trigger.dev@latest dev --env-file .env.trigger)
 *   - Articles ingested with embeddings in the database
 */

import { tasks, runs, configure } from "@trigger.dev/sdk";
import type { generateEnhancedBrief } from "../tasks/briefs/generateEnhancedBrief";

// Configure SDK - use TRIGGER_SECRET_KEY from environment or .env.trigger
configure({
  secretKey: process.env.TRIGGER_SECRET_KEY,
  baseURL: process.env.TRIGGER_API_URL || "https://trigger.thepromptdepot.com",
});

async function main() {
  console.log("Testing personalized brief generation...\n");

  // Example user profile - customize this for testing
  const userProfile = {
    work: {
      industry: "Technology",
      role: "Engineer",
    },
    interests: {
      topics: ["AI", "startups"],
    },
    focusQuery: "What's happening in AI?",
  };

  console.log("User Profile:");
  console.log(JSON.stringify(userProfile, null, 2));
  console.log("\n");

  try {
    // Trigger the task using type-only import
    const handle = await tasks.trigger<typeof generateEnhancedBrief>(
      "generate-enhanced-brief",
      {
        lookbackHours: 48,
        enableResearch: true,
        minArticles: 5, // Lower threshold for testing with limited data
        userProfile,
      }
    );

    console.log(`Task triggered successfully!`);
    console.log(`Run ID: ${handle.id}`);
    console.log(`\nMonitor at: https://trigger.thepromptdepot.com/runs/${handle.id}`);

    // Wait for completion using runs.poll
    console.log("\nWaiting for task to complete...");
    const result = await runs.poll(handle, { pollIntervalMs: 5000 });

    if (result.status === "COMPLETED") {
      console.log("\nBrief generated successfully!");
      console.log("Result:", JSON.stringify(result.output, null, 2));
    } else {
      console.error("\nTask failed with status:", result.status);
    }
  } catch (error) {
    console.error("Error triggering task:", error);
  }
}

main();
