/**
 * Test script for personalized brief generation
 *
 * Usage:
 *   npx tsx trigger/scripts/testPersonalizedBrief.ts
 *
 * Requires:
 *   - Trigger.dev dev server running (pnpm dlx trigger.dev@latest dev --env-file .env.trigger)
 *   - Articles ingested with embeddings in the database
 */

import { tasks } from "@trigger.dev/sdk/v3";
import type { generateEnhancedBrief } from "../tasks/briefs/generateEnhancedBrief";

// Configure the Trigger.dev client
process.env.TRIGGER_SECRET_KEY = process.env.TRIGGER_SECRET_KEY || "tr_dev_Va6sxjkpYrlvqE6B2ywW";
process.env.TRIGGER_API_URL = process.env.TRIGGER_API_URL || "https://trigger.thepromptdepot.com";

async function main() {
  console.log("Testing personalized brief generation...\n");

  // Example user profile - customize this for testing
  const userProfile = {
    work: {
      industry: "Technology",
      company: "Startup",
      role: "Software Engineer",
      seniority: "Senior",
    },
    interests: {
      hobbies: ["photography", "hiking"],
      passions: ["open source", "climate action"],
      topics: ["AI/ML", "distributed systems", "developer tools"],
    },
    geography: {
      location: "San Francisco, CA",
      country: "United States",
      regionsOfInterest: ["Asia Pacific", "Europe"],
    },
    preferences: {
      briefStyle: "analytical" as const,
      depth: "detailed" as const,
      focusAreas: ["artificial intelligence", "semiconductor industry"],
    },
    focusQuery: "How will AI regulation affect the tech industry?",
  };

  console.log("User Profile:");
  console.log(JSON.stringify(userProfile, null, 2));
  console.log("\n");

  try {
    // Trigger the task
    const handle = await tasks.trigger<typeof generateEnhancedBrief>(
      "generate-enhanced-brief",
      {
        lookbackHours: 48,
        enableResearch: true,
        maxResearchQueries: 5,
        userProfile,
        includeForYouSection: true,
      }
    );

    console.log(`Task triggered successfully!`);
    console.log(`Run ID: ${handle.id}`);
    console.log(`\nMonitor at: https://trigger.thepromptdepot.com/runs/${handle.id}`);

    // Wait for completion
    console.log("\nWaiting for task to complete...");
    const result = await tasks.poll(handle, { pollIntervalMs: 5000 });

    if (result.ok) {
      console.log("\nBrief generated successfully!");
      console.log("Result:", JSON.stringify(result.output, null, 2));
    } else {
      console.error("\nTask failed:", result.error);
    }
  } catch (error) {
    console.error("Error triggering task:", error);
  }
}

main();
