# Meridian Brief Enhancement Plan

## Overview
Comprehensive improvements to the intelligence brief system based on research into top newsletters (Axios, Politico Playbook, Morning Brew), personalization best practices, and RSS source quality.

---

## Phase 1: RSS Sources Enhancement

### New Sources to Add

#### Breaking News (4 feeds)
1. **Reuters Business** - `feeds.reuters.com/reuters/businessNews`
2. **AP News** - Use RSSHub or third-party generator
3. **Axios** - `api.axios.com/feed/` (various sections)
4. **Politico Playbook** - `rss.politico.com/playbook.xml`

#### US Politics & Policy (3 feeds)
5. **WSJ Politics** - `feeds.a.dj.com/rss/RSSWorldNews.xml`
6. **Politico Politics** - `rss.politico.com/politics-news.xml`
7. **Axios Politics** - `api.axios.com/feed/politics`

#### Europe / EU News (4 feeds)
8. **Politico Europe** - `politico.eu/feed`
9. **Financial Times Europe** - `ft.com/world/europe?format=rss`
10. **Brussels Morning** - `brusselsmorning.com/feed`
11. **European Parliament** - `europarl.europa.eu` RSS feeds

#### Asia Pacific (3 feeds)
12. **Nikkei Asia** - `asia.nikkei.com/rss/feed/nar`
13. **South China Morning Post** - `scmp.com/rss/91/feed`
14. **Foreign Policy China Brief** - `foreignpolicy.com/category/china-brief/feed`

#### Technology & AI (4 feeds)
15. **Axios Technology** - `api.axios.com/feed/technology`
16. **Bloomberg Technology** - `bloomberg.com/technology?format=rss`
17. **Politico Morning Tech** - `rss.politico.com/morningtech.xml`
18. **The Information** - (subscription required, use excerpts)

#### Geopolitics & International (4 feeds)
19. **Foreign Affairs** - `foreignaffairs.com/rss.xml`
20. **Foreign Policy** - `foreignpolicy.com/feed`
21. **The Economist World** - `economist.com/the-world-this-week/rss.xml`
22. **Council on Foreign Relations** - `cfr.org/rss`

#### Markets & Economics (3 feeds)
23. **FT Markets** - `ft.com/markets?format=rss`
24. **Bloomberg Economics** - `bloomberg.com/economics?format=rss`
25. **The Economist Finance** - `economist.com/finance-and-economics/rss.xml`

---

## Phase 2: Story Format Enhancement (Axios Smart Brevity)

### New Story Template
```markdown
### [Number]. [Active, Compelling Headline]

**Why This Matters**: [2-3 sentences on significance and immediate relevance]

**What's Happening**:
- [Key development with specific numbers/names/dates]
- [Another concrete development]
- [Official statements or reactions]
- [Additional context if needed]

**The Big Picture**: [2-3 paragraphs analyzing implications]
- Immediate impact
- Connection to broader trends
- Second-order effects
- What to watch next

**Key Indicators**:
📊 [Specific metric or decision to monitor]
📊 [Timeline or date to watch]
📊 [Data point that signals change]
```

### Section-Specific Enhancements

#### "For You" Section - Add Personal Context
```markdown
**For Your Desk**: [1-2 sentences connecting to user's industry/role]
```

#### Word Count Targets by Section
- **For You**: 400-600 words (deeper, more relevant)
- **What Matters Now**: 300-450 words (concise but complete)
- **Geographic sections**: 250-400 words (brief regional updates)
- **Topic sections**: 350-500 words (technical depth)

### Visual Enhancements
- Add `---` separators between stories
- Use emoji indicators: 📊 (metrics), 🎯 (action items), ⏰ (timelines)
- Add reading time estimates per section
- Include source count and diversity note

---

## Phase 3: Enhanced User Profile Schema

### Updated TypeScript Type
```typescript
export type UserProfile = {
  // Professional context - enhanced
  work?: {
    industry?: string;
    companyType?: "Startup" | "SMB" | "Enterprise" | "Fortune500" | "Government" | "NonProfit";
    role?: string;
    seniority?: "IC" | "Manager" | "Director" | "VP" | "CSuite" | "Founder";
    department?: string;
    specialization?: string;
  };

  // Interests - enhanced with entity tracking
  interests?: {
    hobbies?: string[];
    passions?: string[];
    topics?: string[];
    // Entity tracking
    companies?: string[];      // Track specific companies
    people?: string[];         // Track specific individuals
    technologies?: string[];   // Track specific technologies
  };

  // Geographic preferences
  geography?: {
    location?: string;
    country?: string;
    regionsOfInterest?: string[];
    localNewsRadius?: number;
  };

  // Content preferences - enhanced
  preferences?: {
    briefStyle?: "analytical" | "executive" | "conversational" | "technical";
    depth?: "summary" | "detailed" | "deep-dive";
    focusAreas?: string[];
    avoidTopics?: string[];
    blockedTopics?: string[];      // Hard blocks
    blockedSources?: string[];     // Publisher blocks
    diversityLevel?: number;       // 0-1 scale (0=max personalization, 1=max diversity)
  };

  // Current focus - enhanced with temporal tracking
  currentFocus?: {
    query?: string;
    researchTopics?: string[];
    activeProjects?: string[];
    timeframe?: "thisWeek" | "thisMonth" | "thisQuarter" | "ongoing";
  };

  // Optional: Focus query (legacy support)
  focusQuery?: string;
};
```

---

## Phase 4: Personalization Algorithm Improvements

### Multi-Signal Scoring
```typescript
const SIGNAL_WEIGHTS = {
  semanticSimilarity: 0.35,   // Embedding-based matching
  topicMatch: 0.25,           // Explicit topic overlap
  geoRelevance: 0.15,         // Geographic match
  professionalMatch: 0.10,    // Industry/role relevance
  freshness: 0.10,            // Temporal recency
  sourceQuality: 0.05,        // Publisher reputation
};
```

### Diversity-Aware Re-ranking (MMR Algorithm)
```typescript
// Maximum Marginal Relevance
MMR_score = λ * relevance(article) - (1-λ) * max_similarity(article, selected)

// λ = 0.7 for personalization focus
// λ = 0.3 for diversity focus
// Default: λ = 0.5 (balanced)
```

### Serendipity Injection
- 10-15% of content from outside user's typical interests
- Adjacent topics in taxonomy
- High-quality articles from trending topics
- Cross-geographic perspectives

### Time-Decay for Interests
```typescript
// Exponential decay on interest weights
weight = baseWeight * Math.exp(-decayRate * daysSinceInteraction)
// decayRate = 0.1 (slow decay for stable interests)
// decayRate = 0.3 (fast decay for trending topics)
```

---

## Phase 5: Discovery Query Improvements

### Better Query Templates by Section
```typescript
const DISCOVERY_QUERIES = {
  breaking: [
    "most significant news developments today major world events",
    "breaking news analysis expert reactions implications",
  ],
  us: [
    "US policy news White House Congress legislation analysis",
    "American politics government decisions federal policy",
  ],
  europe: [
    "European Union policy news Brussels regulations analysis",
    "Europe politics economy UK France Germany developments",
  ],
  asia: [
    "China policy economy technology government analysis",
    "Asia Pacific Japan Korea India geopolitics developments",
  ],
  tech: [
    "artificial intelligence AI breakthroughs OpenAI Google Anthropic analysis",
    "technology startups funding venture capital Silicon Valley news",
  ],
  geopolitics: [
    "international relations diplomacy treaties alliances analysis",
    "global security defense military NATO strategic developments",
  ],
  markets: [
    "financial markets economy Federal Reserve interest rates analysis",
    "global economics trade policy central banks monetary policy",
  ],
};
```

---

## Implementation Checklist

### Phase 1: RSS Sources
- [ ] Add new data sources to database
- [ ] Configure RSS feed URLs
- [ ] Set up ingestion schedules
- [ ] Test feed parsing and quality

### Phase 2: Story Format
- [ ] Update prompt template in sectionedBriefGenerator.ts
- [ ] Add section-specific word targets
- [ ] Add visual indicators (emoji, separators)
- [ ] Add reading time calculations
- [ ] Add source diversity notes

### Phase 3: User Profile
- [ ] Update UserProfile type definition
- [ ] Update UserProfileForResearch type
- [ ] Add entity tracking support
- [ ] Add blocked topics/sources support
- [ ] Add diversity level preference

### Phase 4: Personalization
- [ ] Implement multi-signal scoring
- [ ] Add diversity-aware re-ranking (MMR)
- [ ] Implement serendipity injection
- [ ] Add time-decay for interests
- [ ] Add filter bubble warnings

### Phase 5: Discovery Queries
- [ ] Improve query templates
- [ ] Add markets/economics section
- [ ] Better topic extraction
- [ ] Query result deduplication

---

## Success Metrics

- **Content Diversity**: 6+ sections with unique content
- **Source Diversity**: 10+ unique sources per brief
- **Freshness**: 95%+ articles from last 7 days
- **Personalization**: "For You" section matches user profile
- **Quality**: Axios-style formatting with clear structure
