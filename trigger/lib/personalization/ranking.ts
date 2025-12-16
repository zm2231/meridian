/**
 * Personalization & Ranking Algorithms
 *
 * Implements diversity-aware re-ranking using Maximum Marginal Relevance (MMR)
 * and multi-signal scoring for personalized content selection.
 */

import type { ArticleCluster, ArticleForSection } from "../sectionedBriefGenerator";
import type { UserProfile } from "../types/userProfile";
import { getDiversityLevel, getTrackedEntities, isTopicBlocked, isSourceBlocked } from "../types/userProfile";

/**
 * Signal weights for multi-factor scoring
 * Tuned for balanced personalization without creating filter bubbles
 */
export const SIGNAL_WEIGHTS = {
  semanticSimilarity: 0.35, // Embedding-based matching
  topicMatch: 0.25, // Explicit topic overlap
  geoRelevance: 0.15, // Geographic match
  professionalMatch: 0.10, // Industry/role relevance
  freshness: 0.10, // Temporal recency
  sourceQuality: 0.05, // Publisher reputation
} as const;

/**
 * Source quality scores for known publishers
 * Higher = more trusted/authoritative
 */
const SOURCE_QUALITY_SCORES: Record<string, number> = {
  // Tier 1: Major wire services and papers of record
  "reuters.com": 0.95,
  "apnews.com": 0.95,
  "nytimes.com": 0.90,
  "washingtonpost.com": 0.90,
  "wsj.com": 0.90,
  "ft.com": 0.90,
  "economist.com": 0.90,
  "bbc.com": 0.88,
  "bbc.co.uk": 0.88,

  // Tier 2: Major news outlets
  "bloomberg.com": 0.85,
  "politico.com": 0.85,
  "politico.eu": 0.85,
  "axios.com": 0.85,
  "foreignaffairs.com": 0.85,
  "foreignpolicy.com": 0.85,
  "theguardian.com": 0.82,

  // Tier 3: Quality tech/business sources
  "techcrunch.com": 0.78,
  "wired.com": 0.78,
  "arstechnica.com": 0.78,
  "theverge.com": 0.75,
  "cnbc.com": 0.75,

  // Default for unknown sources
  default: 0.50,
};

/**
 * Get source quality score for a domain
 */
export function getSourceQuality(sourceName: string): number {
  const domain = sourceName.toLowerCase().replace("www.", "");
  return SOURCE_QUALITY_SCORES[domain] ?? SOURCE_QUALITY_SCORES.default;
}

/**
 * Calculate freshness score with exponential decay
 * @param publishedAt - Article publish date
 * @param halfLifeHours - Hours until score is halved (default: 24h)
 */
export function calculateFreshnessScore(
  publishedAt: Date | null,
  halfLifeHours = 24
): number {
  if (!publishedAt) return 0.5; // Unknown date gets neutral score

  const now = Date.now();
  const pubTime = publishedAt.getTime();
  const hoursOld = (now - pubTime) / (1000 * 60 * 60);

  // Exponential decay: score = e^(-λt) where λ = ln(2)/halfLife
  const decayRate = Math.LN2 / halfLifeHours;
  return Math.exp(-decayRate * hoursOld);
}

/**
 * Calculate topic match score between cluster topics and user interests
 */
export function calculateTopicMatchScore(
  clusterTopics: string[],
  userProfile: UserProfile
): number {
  const entities = getTrackedEntities(userProfile);
  const userTopics = new Set([
    ...entities.topics,
    ...entities.companies,
    ...entities.people,
    ...entities.technologies,
  ].map((t) => t.toLowerCase()));

  if (userTopics.size === 0) return 0.5; // No preferences = neutral

  const clusterTopicsLower = clusterTopics.map((t) => t.toLowerCase());
  let matches = 0;

  for (const topic of clusterTopicsLower) {
    for (const userTopic of userTopics) {
      if (topic.includes(userTopic) || userTopic.includes(topic)) {
        matches++;
        break;
      }
    }
  }

  return Math.min(1, matches / Math.min(clusterTopics.length, 3));
}

/**
 * Calculate geographic relevance score
 */
export function calculateGeoRelevanceScore(
  clusterGeography: string | undefined,
  userProfile: UserProfile
): number {
  if (!clusterGeography) return 0.5; // Unknown geo = neutral

  const userRegions = userProfile.geography?.regionsOfInterest ?? [];
  const userLocation = userProfile.geography?.location?.toLowerCase();
  const userCountry = userProfile.geography?.country?.toLowerCase();

  const clusterGeoLower = clusterGeography.toLowerCase();

  // Check direct match with user location
  if (userLocation && clusterGeoLower.includes(userLocation)) return 1.0;
  if (userCountry && clusterGeoLower.includes(userCountry)) return 0.9;

  // Check regions of interest
  for (const region of userRegions) {
    if (clusterGeoLower.includes(region.toLowerCase())) return 0.8;
  }

  return 0.3; // Low relevance for unrelated geography
}

/**
 * Calculate professional match score based on industry/role alignment
 */
export function calculateProfessionalMatchScore(
  clusterTopics: string[],
  articleText: string,
  userProfile: UserProfile
): number {
  const work = userProfile.work;
  if (!work?.industry && !work?.role && !work?.specialization) {
    return 0.5; // No work context = neutral
  }

  const textLower = articleText.toLowerCase();
  const topicsLower = clusterTopics.map((t) => t.toLowerCase());
  let score = 0;

  // Industry match
  if (work.industry) {
    const industry = work.industry.toLowerCase();
    if (textLower.includes(industry) || topicsLower.some((t) => t.includes(industry))) {
      score += 0.4;
    }
  }

  // Role-specific keywords
  if (work.role) {
    const roleLower = work.role.toLowerCase();
    const roleKeywords: Record<string, string[]> = {
      engineer: ["development", "technical", "architecture", "infrastructure"],
      product: ["product", "roadmap", "feature", "user research"],
      marketing: ["marketing", "brand", "campaign", "growth"],
      sales: ["sales", "revenue", "pipeline", "deals"],
      finance: ["finance", "budget", "revenue", "costs"],
      executive: ["strategy", "leadership", "board", "investors"],
    };

    for (const [role, keywords] of Object.entries(roleKeywords)) {
      if (roleLower.includes(role)) {
        if (keywords.some((k) => textLower.includes(k))) {
          score += 0.3;
        }
        break;
      }
    }
  }

  // Specialization match
  if (work.specialization) {
    const spec = work.specialization.toLowerCase();
    if (textLower.includes(spec) || topicsLower.some((t) => t.includes(spec))) {
      score += 0.3;
    }
  }

  return Math.min(1, score);
}

/**
 * Calculate multi-signal relevance score for a cluster
 */
export function calculateRelevanceScore(
  cluster: ArticleCluster,
  userProfile?: UserProfile
): number {
  if (!userProfile) {
    // No personalization - use basic scoring
    return cluster.score;
  }

  // Get representative article text for analysis
  const articleText = cluster.articles
    .slice(0, 3)
    .map((a) => `${a.title} ${a.embeddingText}`)
    .join(" ");

  // Average freshness across cluster articles
  const avgFreshness =
    cluster.articles.reduce((sum, a) => sum + calculateFreshnessScore(a.publishedAt), 0) /
    cluster.articles.length;

  // Average source quality
  const avgSourceQuality =
    cluster.articles.reduce((sum, a) => sum + getSourceQuality(a.sourceName), 0) /
    cluster.articles.length;

  // Calculate individual signal scores
  const scores = {
    semanticSimilarity: cluster.score / 10, // Normalize existing cluster score
    topicMatch: calculateTopicMatchScore(cluster.topics, userProfile),
    geoRelevance: calculateGeoRelevanceScore(cluster.geography, userProfile),
    professionalMatch: calculateProfessionalMatchScore(cluster.topics, articleText, userProfile),
    freshness: avgFreshness,
    sourceQuality: avgSourceQuality,
  };

  // Weighted sum
  return (
    scores.semanticSimilarity * SIGNAL_WEIGHTS.semanticSimilarity +
    scores.topicMatch * SIGNAL_WEIGHTS.topicMatch +
    scores.geoRelevance * SIGNAL_WEIGHTS.geoRelevance +
    scores.professionalMatch * SIGNAL_WEIGHTS.professionalMatch +
    scores.freshness * SIGNAL_WEIGHTS.freshness +
    scores.sourceQuality * SIGNAL_WEIGHTS.sourceQuality
  );
}

/**
 * Calculate similarity between two clusters using topic overlap
 * Used for MMR diversity penalty
 */
export function calculateClusterSimilarity(
  cluster1: ArticleCluster,
  cluster2: ArticleCluster
): number {
  const topics1 = new Set(cluster1.topics.map((t) => t.toLowerCase()));
  const topics2 = new Set(cluster2.topics.map((t) => t.toLowerCase()));

  if (topics1.size === 0 || topics2.size === 0) return 0;

  // Jaccard similarity
  const intersection = [...topics1].filter((t) => topics2.has(t)).length;
  const union = new Set([...topics1, ...topics2]).size;

  let similarity = intersection / union;

  // Boost similarity if same geography
  if (cluster1.geography && cluster1.geography === cluster2.geography) {
    similarity = Math.min(1, similarity + 0.2);
  }

  // Boost similarity if same source
  const sources1 = new Set(cluster1.articles.map((a) => a.sourceName));
  const sources2 = new Set(cluster2.articles.map((a) => a.sourceName));
  const sourceOverlap = [...sources1].filter((s) => sources2.has(s)).length;
  if (sourceOverlap > 0) {
    similarity = Math.min(1, similarity + 0.1);
  }

  return similarity;
}

/**
 * Maximum Marginal Relevance (MMR) Re-ranking
 *
 * Balances relevance with diversity to avoid repetitive content.
 * Formula: MMR = λ * relevance(d) - (1-λ) * max_similarity(d, selected)
 *
 * @param clusters - Clusters to rank
 * @param userProfile - User profile for personalization
 * @param maxResults - Maximum clusters to return
 * @param lambda - Balance parameter (0=max diversity, 1=max relevance, default 0.5)
 */
export function mmrRerank(
  clusters: ArticleCluster[],
  userProfile?: UserProfile,
  maxResults = 20,
  lambda?: number
): ArticleCluster[] {
  if (clusters.length === 0) return [];

  // Get lambda from user profile diversity preference or use default
  const effectiveLambda = lambda ?? (userProfile ? 1 - getDiversityLevel(userProfile) : 0.5);

  // Filter blocked content
  const filteredClusters = userProfile
    ? clusters.filter((cluster) => {
        // Check blocked topics
        for (const topic of cluster.topics) {
          if (isTopicBlocked(topic, userProfile)) return false;
        }
        // Check blocked sources
        for (const article of cluster.articles) {
          if (isSourceBlocked(article.sourceName, userProfile)) return false;
        }
        return true;
      })
    : clusters;

  // Pre-calculate relevance scores
  const relevanceScores = new Map<ArticleCluster, number>();
  for (const cluster of filteredClusters) {
    relevanceScores.set(cluster, calculateRelevanceScore(cluster, userProfile));
  }

  const selected: ArticleCluster[] = [];
  const remaining = new Set(filteredClusters);

  // Greedily select clusters using MMR
  while (selected.length < maxResults && remaining.size > 0) {
    let bestCluster: ArticleCluster | null = null;
    let bestScore = -Infinity;

    for (const candidate of remaining) {
      const relevance = relevanceScores.get(candidate) ?? 0;

      // Calculate max similarity to already selected clusters
      let maxSimilarity = 0;
      for (const selectedCluster of selected) {
        const sim = calculateClusterSimilarity(candidate, selectedCluster);
        maxSimilarity = Math.max(maxSimilarity, sim);
      }

      // MMR score
      const mmrScore = effectiveLambda * relevance - (1 - effectiveLambda) * maxSimilarity;

      if (mmrScore > bestScore) {
        bestScore = mmrScore;
        bestCluster = candidate;
      }
    }

    if (bestCluster) {
      selected.push(bestCluster);
      remaining.delete(bestCluster);
    } else {
      break;
    }
  }

  return selected;
}

/**
 * Inject serendipitous content
 *
 * Adds 10-15% content from outside user's typical interests
 * to combat filter bubbles and promote discovery.
 *
 * @param clusters - Already ranked clusters
 * @param allClusters - Full pool of available clusters
 * @param userProfile - User profile for determining "outside interests"
 * @param serendipityRatio - Fraction of content to make serendipitous (default 0.12)
 */
export function injectSerendipity(
  clusters: ArticleCluster[],
  allClusters: ArticleCluster[],
  userProfile?: UserProfile,
  serendipityRatio = 0.12
): ArticleCluster[] {
  if (!userProfile || clusters.length === 0) return clusters;

  const targetSerendipitous = Math.ceil(clusters.length * serendipityRatio);
  const selectedIds = new Set(clusters.map((c) => c.title));
  const entities = getTrackedEntities(userProfile);

  // Find clusters that DON'T match user's typical interests
  const outsideInterests = allClusters.filter((cluster) => {
    // Skip already selected
    if (selectedIds.has(cluster.title)) return false;

    // Skip blocked content
    for (const topic of cluster.topics) {
      if (isTopicBlocked(topic, userProfile)) return false;
    }

    // Check if topics DON'T match user interests
    const userTopics = new Set([...entities.topics, ...entities.companies].map((t) => t.toLowerCase()));
    const topicsLower = cluster.topics.map((t) => t.toLowerCase());

    const hasMatch = topicsLower.some((t) =>
      [...userTopics].some((ut) => t.includes(ut) || ut.includes(t))
    );

    // We want clusters that DON'T match but are still high quality
    if (!hasMatch) {
      const avgSourceQuality =
        cluster.articles.reduce((sum, a) => sum + getSourceQuality(a.sourceName), 0) /
        cluster.articles.length;
      return avgSourceQuality > 0.6; // Only high-quality serendipitous content
    }

    return false;
  });

  // Sort by cluster score (base quality)
  outsideInterests.sort((a, b) => b.score - a.score);

  // Take top serendipitous clusters
  const serendipitousClusters = outsideInterests.slice(0, targetSerendipitous);

  // Interleave serendipitous content throughout the list
  const result = [...clusters];
  for (let i = 0; i < serendipitousClusters.length; i++) {
    // Insert every N items (spread throughout)
    const insertPosition = Math.min(
      result.length,
      Math.floor((i + 1) * (clusters.length / (serendipitousClusters.length + 1)))
    );
    result.splice(insertPosition, 0, serendipitousClusters[i]);
  }

  return result;
}

/**
 * Full personalization pipeline
 *
 * 1. Filter blocked content
 * 2. Calculate multi-signal relevance scores
 * 3. Apply MMR diversity-aware re-ranking
 * 4. Inject serendipitous content
 */
export function personalizeAndRank(
  clusters: ArticleCluster[],
  userProfile?: UserProfile,
  options: {
    maxResults?: number;
    enableSerendipity?: boolean;
    serendipityRatio?: number;
  } = {}
): ArticleCluster[] {
  const { maxResults = 25, enableSerendipity = true, serendipityRatio = 0.12 } = options;

  // Step 1-3: MMR re-ranking (includes filtering and scoring)
  const ranked = mmrRerank(clusters, userProfile, maxResults);

  // Step 4: Serendipity injection
  if (enableSerendipity && userProfile) {
    return injectSerendipity(ranked, clusters, userProfile, serendipityRatio);
  }

  return ranked;
}
