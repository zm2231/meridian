ALTER TYPE "public"."source_type" ADD VALUE 'EXA';--> statement-breakpoint
CREATE TABLE "article_summaries" (
	"id" serial PRIMARY KEY NOT NULL,
	"ingested_item_id" integer,
	"url_hash" text NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"summary_embedding" vector(384),
	"topics" jsonb,
	"geography" text,
	"entities" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp,
	CONSTRAINT "article_summaries_url_hash_unique" UNIQUE("url_hash")
);
--> statement-breakpoint
CREATE TABLE "research_articles" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"query" text NOT NULL,
	"query_intent" text NOT NULL,
	"url" text NOT NULL,
	"title" text,
	"text" text,
	"author" text,
	"published_date" timestamp,
	"score" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "article_summaries" ADD CONSTRAINT "article_summaries_ingested_item_id_ingested_items_id_fk" FOREIGN KEY ("ingested_item_id") REFERENCES "public"."ingested_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "summaryEmbeddingIndex" ON "article_summaries" USING hnsw ("summary_embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "researchArticlesRunIdIndex" ON "research_articles" USING btree ("run_id");