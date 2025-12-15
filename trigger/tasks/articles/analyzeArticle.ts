import { task, logger } from "@trigger.dev/sdk/v3";
import { getDb } from "../../lib/db";
import { uploadToR2 } from "../../lib/storage";
import { createEmbeddings } from "../../lib/embeddings";
import { getArticleRepresentationPrompt } from "../../lib/prompts";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { generateText } from "ai";
import { $ingested_items, eq } from "@meridian/database";

export type AnalyzeArticlePayload = {
  articleId: number;
  title: string;
  url: string;
  content: string;
  usedBrowser: boolean;
  publishedTime?: string;
};

const CONTENT_SIZE_THRESHOLD = 10240; // 10KB

/**
 * Analyzes article content with AI and generates embeddings
 * Updates the database with processed content
 */
export const analyzeArticle = task({
  id: "analyze-article",
  retry: {
    maxAttempts: 3,
    factor: 2,
    minTimeoutInMs: 2000,
    maxTimeoutInMs: 60000,
    randomize: true,
  },
  run: async (payload: AnalyzeArticlePayload) => {
    const { articleId, title, url, content, usedBrowser, publishedTime } =
      payload;
    const db = getDb();

    logger.info("Analyzing article", { articleId, title });

    // Initialize Google AI
    const google = createGoogleGenerativeAI({
      apiKey: process.env.GEMINI_API_KEY!,
      baseURL:
        process.env.GEMINI_BASE_URL ||
        "https://generativelanguage.googleapis.com/v1beta",
    });

    // Generate article representation
    logger.info("Generating article representation", { articleId });
    const representation = await generateText({
      model: google("gemini-2.5-flash-latest"),
      temperature: 0,
      prompt: getArticleRepresentationPrompt(title, url, content),
    });

    // Generate embeddings
    logger.info("Generating embeddings", { articleId });
    const embeddingResult = await createEmbeddings([representation.text]);
    if (embeddingResult.isErr()) {
      await db
        .update($ingested_items)
        .set({
          status: "FAILED_EMBEDDING",
          processed_at: new Date(),
          fail_reason: `Embedding failed: ${embeddingResult.error.message}`,
        })
        .where(eq($ingested_items.id, articleId));

      throw new Error(`Embedding failed: ${embeddingResult.error.message}`);
    }

    const embedding = embeddingResult.value[0];

    // Handle content storage (10KB threshold)
    const wordCount = content.split(" ").length;
    let contentBodyText: string;
    let contentBodyR2Key: string | null = null;

    if (content.length <= CONTENT_SIZE_THRESHOLD) {
      contentBodyText = content;
    } else {
      contentBodyText = `${content.substring(0, CONTENT_SIZE_THRESHOLD)}...`;

      // Store full content in R2
      const date = publishedTime ? new Date(publishedTime) : new Date();
      const r2Key = `processed_content/${date.getUTCFullYear()}/${date.getUTCMonth() + 1}/${date.getUTCDate()}/${articleId}.txt`;

      try {
        await uploadToR2(r2Key, content, "text/plain");
        contentBodyR2Key = r2Key;
        logger.info("Stored full content in R2", {
          articleId,
          r2Key,
          contentLength: content.length,
        });
      } catch (r2Error) {
        logger.error("Failed to store content in R2", {
          articleId,
          r2Key,
          error: r2Error,
        });
        // Continue with truncated content in DB only
      }
    }

    // Update database
    await db
      .update($ingested_items)
      .set({
        processed_at: new Date(),
        display_title: title,
        content_body_text: contentBodyText,
        content_body_r2_key: contentBodyR2Key,
        embedding: embedding,
        embedding_text: representation.text,
        status: "PROCESSED",
        word_count: wordCount,
        usedBrowser: usedBrowser,
      })
      .where(eq($ingested_items.id, articleId));

    logger.info("Article processed successfully", { articleId });

    return { articleId, status: "processed" };
  },
});
