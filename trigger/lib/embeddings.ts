import { err, ok, Result } from "neverthrow";
import { z } from "zod";

const embeddingsResponseSchema = z.object({
  embeddings: z.array(z.array(z.number())),
});

export async function createEmbeddings(
  texts: string[]
): Promise<Result<number[][], Error>> {
  if (!process.env.MERIDIAN_ML_SERVICE_URL) {
    return err(new Error("MERIDIAN_ML_SERVICE_URL is required"));
  }
  if (!process.env.MERIDIAN_ML_SERVICE_API_KEY) {
    return err(new Error("MERIDIAN_ML_SERVICE_API_KEY is required"));
  }

  try {
    const response = await fetch(
      `${process.env.MERIDIAN_ML_SERVICE_URL}/embeddings`,
      {
        method: "POST",
        body: JSON.stringify({ texts }),
        headers: {
          Authorization: `Bearer ${process.env.MERIDIAN_ML_SERVICE_API_KEY}`,
          "Content-Type": "application/json",
        },
      }
    );

    if (!response.ok) {
      return err(
        new Error(`Failed to fetch embeddings: ${response.statusText}`)
      );
    }

    const jsonResult = await response.json();
    const parsedResponse = embeddingsResponseSchema.safeParse(jsonResult);

    if (parsedResponse.success === false) {
      return err(
        new Error(`Invalid response ${JSON.stringify(parsedResponse.error)}`)
      );
    }

    return ok(parsedResponse.data.embeddings);
  } catch (error) {
    return err(error instanceof Error ? error : new Error(String(error)));
  }
}
