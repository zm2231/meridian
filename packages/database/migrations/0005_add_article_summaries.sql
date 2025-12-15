-- Add article_summaries table for caching and deduplication
-- Migration: 0005_add_article_summaries

CREATE TABLE IF NOT EXISTS "article_summaries" (
  "id" serial PRIMARY KEY NOT NULL,
  "ingested_item_id" integer REFERENCES "ingested_items"("id"),
  "url_hash" text NOT NULL UNIQUE,
  "title" text NOT NULL,
  "summary" text NOT NULL,
  "summary_embedding" vector(384),
  "topics" jsonb,
  "geography" text,
  "entities" jsonb,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "expires_at" timestamp
);

-- Create HNSW index for similarity search on summary embeddings
CREATE INDEX IF NOT EXISTS "summaryEmbeddingIndex" ON "article_summaries"
USING hnsw ("summary_embedding" vector_cosine_ops);

-- Create index on url_hash for fast deduplication lookups
CREATE INDEX IF NOT EXISTS "article_summaries_url_hash_idx" ON "article_summaries" ("url_hash");

-- Create index on expires_at for cache cleanup
CREATE INDEX IF NOT EXISTS "article_summaries_expires_at_idx" ON "article_summaries" ("expires_at");
