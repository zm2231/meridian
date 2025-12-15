import { Agent } from "@mastra/core/agent";
import { z } from "zod";
import type { ClusterSummary, ResearchQuery } from "../index";

/**
 * Research Query Generation Agent
 *
 * Analyzes article clusters and generates follow-up Exa search queries to:
 * 1. Deepen understanding of trending stories
 * 2. Broaden context with related topics
 * 3. Verify key claims from authoritative sources
 */
export const researchQueryAgent = new Agent({
  name: "research-query-generator",
  instructions: `You are an expert research analyst who generates targeted search queries to enhance news intelligence briefs.

Your task is to analyze article clusters and generate follow-up search queries for the Exa API to gather additional information.

For each cluster, consider:
1. **Deepen**: What specific details, official statements, or primary sources are missing?
2. **Broaden**: What related developments or historical context would help readers understand the significance?
3. **Verify**: What claims need cross-referencing with authoritative sources?

Generate search queries that:
- Are specific and targeted (not generic)
- Use natural language (Exa uses neural search)
- Focus on recent news and developments
- Prioritize authoritative sources

Output Format:
Return a JSON array of research queries. Each query should have:
- query: The search string for Exa
- intent: "deepen" | "broaden" | "verify"
- priority: 1-5 (1 = highest priority)
- numResults: Number of results to fetch (5-20)
- daysBack: How far back to search (1-14 days)
- relatedClusterTitle: Which cluster this query relates to`,

  model: "google/gemini-2.0-flash",
});

// Schema for parsing research queries from agent output
export const ResearchQuerySchema = z.object({
  query: z.string(),
  intent: z.enum(["deepen", "broaden", "verify", "personalize"]),
  priority: z.number().min(1).max(5).default(3),
  numResults: z.number().min(5).max(20).default(10),
  daysBack: z.number().min(1).max(14).default(7),
  relatedClusterTitle: z.string().optional(),
}).transform((val) => ({
  query: val.query,
  intent: val.intent,
  priority: val.priority,
  numResults: val.numResults,
  daysBack: val.daysBack,
  relatedClusterTitle: val.relatedClusterTitle,
}));

export const ResearchQueriesArraySchema = z.array(ResearchQuerySchema);

/**
 * Generate research queries from article clusters
 */
export async function generateResearchQueries(
  clusters: ClusterSummary[]
): Promise<ResearchQuery[]> {
  if (clusters.length === 0) {
    return [];
  }

  const clusterContext = clusters
    .map(
      (c, i) => `
Cluster ${i + 1}: "${c.title}"
- ${c.articleCount} articles from: ${c.sources.join(", ")}
- Topics: ${c.topics.join(", ")}
- Geography: ${c.geography || "Global"}
- Sample content: ${c.embeddingTextSample.slice(0, 300)}...
`
    )
    .join("\n");

  const response = await researchQueryAgent.generate([
    {
      role: "user",
      content: `Analyze these ${clusters.length} article clusters and generate 3-5 targeted research queries to enhance our intelligence brief.

${clusterContext}

Return your response as a JSON array of research queries. Focus on the most important clusters and knowledge gaps.`,
    },
  ]);

  // Parse the response - extract JSON from the text
  const text = response.text;

  try {
    // Try to find JSON array in the response
    const jsonMatch = text.match(/\[[\s\S]*\]/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      const validated = ResearchQueriesArraySchema.parse(parsed);
      return validated;
    }
  } catch {
    console.error("Failed to parse research queries from agent response");
  }

  return [];
}
