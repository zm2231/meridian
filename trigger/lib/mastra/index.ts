/**
 * Mastra AI Framework Configuration
 *
 * Provides agent orchestration capabilities for:
 * - Research query generation
 * - Dynamic content analysis
 * - Multi-step reasoning workflows
 */

// Re-export agents for easy access
export { researchQueryAgent, generateResearchQueries } from "./agents/researchAgent";

// Types for research queries
export type ResearchQueryIntent = "deepen" | "broaden" | "verify" | "personalize";

export type ResearchQuery = {
  query: string;
  intent: ResearchQueryIntent;
  priority: number;
  numResults: number;
  daysBack: number;
  relatedClusterTitle?: string;
};

export type ClusterSummary = {
  title: string;
  articleCount: number;
  sources: string[];
  topics: string[];
  geography?: string;
  embeddingTextSample: string;
};
