import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  vector,
  bigserial,
  unique,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { DataSourceConfigWrapperType } from './validators/dataSourceConfig';
import type { AnalysisPayloadWrapper } from './validators/analysisPayload';

/**
 * Note: We use $ to denote the table objects
 * This frees up the uses of sources, articles, reports, etc as variables in the codebase
 **/

export const ingestedItemStatusEnum = pgEnum('ingested_item_status', [
  'NEW',
  'PENDING_PROCESSING',
  'PROCESSED',
  'FAILED_RENDER',
  'FAILED_FETCH',
  'FAILED_PROCESSING',
  'FAILED_EMBEDDING',
  'FAILED_R2_UPLOAD',
  'SKIPPED_PDF',
  'SKIPPED_TOO_OLD',
]);

export const sourceTypeEnum = pgEnum('source_type', ['RSS', 'EXA']);

export const $publishers = pgTable('publishers', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  base_url: text('base_url'),
  created_at: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
});

export const $data_sources = pgTable('data_sources', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  source_type: sourceTypeEnum().notNull(),
  config: jsonb('config').$type<DataSourceConfigWrapperType>().notNull(), // Stores source-specific config like {"url": "...", "config_schema_version": "1.0", "paywall": false, "category": "..."}
  config_version_hash: text('config_version_hash'), // Hash of config to detect changes
  publisher_id: integer('publisher_id').references(() => $publishers.id),
  scrape_frequency_minutes: integer('scrape_frequency_minutes').notNull().default(240), // Default: 4 hours
  lastChecked: timestamp('last_checked', { mode: 'date' }),
  do_initialized_at: timestamp('do_initialized_at', { mode: 'date' }),
  created_at: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull(),
});

export const $ingested_items = pgTable(
  'ingested_items',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),

    item_id_from_source: text('item_id_from_source').notNull(), // RSS guid, Tweet ID, etc.
    raw_data_r2_key: text('raw_data_r2_key').notNull(), // R2 key for original payload

    display_title: text('display_title'), // nullable, might be derived later
    url_to_original: text('url_to_original').notNull().unique(),
    published_at: timestamp('published_at', { mode: 'date' }),

    status: ingestedItemStatusEnum().default('NEW'),

    content_body_r2_key: text('content_body_r2_key'), // R2 key for processed text
    content_body_text: text('content_body_text'), // inline snippet or full text if small
    word_count: integer('word_count'),

    embedding_text: text('embedding_text'), // text used to generate embedding
    analysis_payload: jsonb('analysis_payload').$type<typeof AnalysisPayloadWrapper>(), // structured LLM analysis
    source_specific_metadata: jsonb('source_specific_metadata'), // small, queryable metadata

    usedBrowser: boolean('used_browser'),
    embedding: vector('embedding', { dimensions: 384 }),
    fail_reason: text('fail_reason'),

    data_source_id: integer('data_source_id')
      .references(() => $data_sources.id)
      .notNull(),

    processed_at: timestamp('processed_at', { mode: 'date' }),
    ingested_at: timestamp('ingested_at', { mode: 'date' }).default(sql`CURRENT_TIMESTAMP`),
  },
  table => [
    index('embeddingIndex').using('hnsw', table.embedding.op('vector_cosine_ops')),
    unique('uniqueSourceItem').on(table.data_source_id, table.item_id_from_source),
  ]
);

export const $reports = pgTable('reports', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  content: text('content').notNull(),

  totalArticles: integer('total_articles').notNull(),
  totalSources: integer('total_sources').notNull(),

  usedArticles: integer('used_articles').notNull(),
  usedSources: integer('used_sources').notNull(),

  tldr: text('tldr'),

  clustering_params: jsonb('clustering_params'),

  model_author: text('model_author'),

  createdAt: timestamp('created_at', { mode: 'date' })
    .default(sql`CURRENT_TIMESTAMP`)
    .notNull(),
});

export const $newsletter = pgTable('newsletter', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  createdAt: timestamp('created_at', { mode: 'date' }).default(sql`CURRENT_TIMESTAMP`),
});

/**
 * Research articles from Exa API queries
 * Stored separately to avoid Trigger.dev payload size limits
 */
export const $research_articles = pgTable(
  'research_articles',
  {
    id: serial('id').primaryKey(),
    run_id: text('run_id').notNull(), // Trigger.dev run ID for grouping
    query: text('query').notNull(), // The search query that found this article
    query_intent: text('query_intent').notNull(), // deepen, broaden, verify, personalize
    url: text('url').notNull(),
    title: text('title'),
    text: text('text'), // Full article text
    author: text('author'),
    published_date: timestamp('published_date', { mode: 'date' }),
    score: integer('score'), // Exa relevance score (stored as int * 1000)
    created_at: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => [
    index('researchArticlesRunIdIndex').on(table.run_id),
  ]
);

/**
 * Article summaries for caching and deduplication
 * Stores AI-generated summaries with embeddings to avoid re-processing
 */
export const $article_summaries = pgTable(
  'article_summaries',
  {
    id: serial('id').primaryKey(),
    ingested_item_id: integer('ingested_item_id').references(() => $ingested_items.id),
    url_hash: text('url_hash').notNull().unique(), // SHA256 of URL for deduplication
    title: text('title').notNull(),
    summary: text('summary').notNull(), // AI-generated summary
    summary_embedding: vector('summary_embedding', { dimensions: 384 }),
    topics: jsonb('topics').$type<string[]>(), // Extracted topics
    geography: text('geography'), // Geographic focus (us, europe, asia, etc.)
    entities: jsonb('entities').$type<string[]>(), // Key people, orgs, products
    created_at: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
    expires_at: timestamp('expires_at', { mode: 'date' }), // TTL for cache invalidation
  },
  table => [
    index('summaryEmbeddingIndex').using('hnsw', table.summary_embedding.op('vector_cosine_ops')),
  ]
);

// ============================================================
// USER MANAGEMENT TABLES
// ============================================================

/**
 * User profile JSONB type definitions
 * Matches the UserProfile type from trigger/lib/types/userProfile.ts
 */
export type UserWorkProfile = {
  industry?: string;
  companyType?: string;
  company?: string;
  role?: string;
  seniority?: string;
  department?: string;
  specialization?: string;
};

export type UserInterestsProfile = {
  hobbies?: string[];
  passions?: string[];
  topics?: string[];
  companies?: string[];
  people?: string[];
  technologies?: string[];
};

export type UserGeographyProfile = {
  location?: string;
  country?: string;
  regionsOfInterest?: string[];
  localNewsRadius?: number;
};

export type UserPreferencesProfile = {
  briefStyle?: 'analytical' | 'executive' | 'conversational' | 'technical';
  depth?: 'summary' | 'detailed' | 'deep-dive';
  focusAreas?: string[];
  avoidTopics?: string[];
  blockedTopics?: string[];
  blockedSources?: string[];
  diversityLevel?: number;
};

export type UserCurrentFocusProfile = {
  query?: string;
  researchTopics?: string[];
  activeProjects?: string[];
  timeframe?: 'thisWeek' | 'thisMonth' | 'thisQuarter' | 'ongoing';
};

/**
 * Users table - core user identity
 * Authentication is handled externally (Clerk, etc.)
 */
export const $users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: text('email').notNull().unique(),
  name: text('name'),
  avatar_url: text('avatar_url'),
  auth_provider: text('auth_provider'), // 'clerk', 'google', 'email', etc.
  auth_provider_id: text('auth_provider_id'), // External ID from auth provider
  created_at: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull(),
});

/**
 * User profiles - personalization data
 * Stored as JSONB to match the flexible UserProfile type
 */
export const $user_profiles = pgTable('user_profiles', {
  id: serial('id').primaryKey(),
  user_id: integer('user_id')
    .references(() => $users.id, { onDelete: 'cascade' })
    .unique()
    .notNull(),
  work: jsonb('work').$type<UserWorkProfile>(),
  interests: jsonb('interests').$type<UserInterestsProfile>(),
  geography: jsonb('geography').$type<UserGeographyProfile>(),
  preferences: jsonb('preferences').$type<UserPreferencesProfile>(),
  current_focus: jsonb('current_focus').$type<UserCurrentFocusProfile>(),
  created_at: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  updated_at: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull(),
});

/**
 * User data sources - custom RSS feeds per user
 * Users can add their own sources (Exa-primary, RSS as optional backup)
 */
export const $user_data_sources = pgTable(
  'user_data_sources',
  {
    id: serial('id').primaryKey(),
    user_id: integer('user_id')
      .references(() => $users.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    source_type: sourceTypeEnum().notNull().default('RSS'),
    config: jsonb('config').$type<DataSourceConfigWrapperType>().notNull(),
    is_enabled: boolean('is_enabled').default(true),
    last_checked: timestamp('last_checked', { mode: 'date' }),
    created_at: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
  },
  table => [
    index('userDataSourcesUserIdIndex').on(table.user_id),
  ]
);
