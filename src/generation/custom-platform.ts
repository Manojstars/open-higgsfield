import { toCustomAuthHeader, type StoredCredentials } from "./credentials";
import { PlatformError, type GenerationStatus, type QueuedGeneration } from "./platform";

/**
 * OpenAI-compatible custom endpoint client.
 *
 * Image generation is synchronous on these endpoints (POST
 * {baseUrl}/images/generations returns the image in the same response),
 * while the studio UI expects the platform's queued flow: submit returns a
 * request id, then the UI polls status. We bridge that by completing the
 * generation inside submit() and holding the result in memory for the
 * status() call that follows. This is a single-instance self-host design:
 * results live in this server process and are dropped after polling.
 */

type StoredResult = {
  status: GenerationStatus;
  createdAt: number;
};

const results = new Map<string, StoredResult>();
const RESULT_TTL_MS = 15 * 60 * 1000;

const SIZE_BY_ASPECT: Record<string, string> = {
  "1:1": "1024x1024",
  "16:9": "1792x1024",
  "9:16": "1024x1792",
  "4:3": "1024x768",
  "3:4": "768x1024",
  "3:2": "1536x1024",
  "2:3": "1024x1536",
};

export type CustomSubmitInput = {
  prompt: string;
  aspectRatio?: string;
  batchSize?: number;
  referenceImageUrl?: string;
};

export function createCustomClient(credentials: StoredCredentials) {
  const baseUrl = (credentials.baseUrl ?? "").replace(/\/$/, "");
  const auth = toCustomAuthHeader(credentials);
  const model = credentials.imageModel || "auto";

  async function submitImage(input: CustomSubmitInput): Promise<QueuedGeneration> {
    const requestId = `custom-${crypto.randomUUID()}`;
    const body: Record<string, unknown> = {
      model,
      prompt: input.prompt,
      n: Math.min(Math.max(input.batchSize ?? 1, 1), 4),
      response_format: "b64_json",
    };
    const size = input.aspectRatio ? SIZE_BY_ASPECT[input.aspectRatio] : undefined;
    if (size) body.size = size;
    if (input.referenceImageUrl) body.image = input.referenceImageUrl;

    let payload: unknown;
    try {
      const response = await fetch(`${baseUrl}/images/generations`, {
        method: "POST",
        headers: {
          [auth.name]: auth.value,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      payload = await readJson(response);
      if (!response.ok) throw new PlatformError(response.status, payload);
    } catch (caught) {
      if (caught instanceof PlatformError) throw caught;
      throw new PlatformError(502, {
        detail: `Could not reach custom endpoint: ${caught instanceof Error ? caught.message : String(caught)}`,
      });
    }

    const images = extractImages(payload);
    if (!images.length) {
      throw new PlatformError(502, {
        detail: "Custom endpoint returned no image (expected data[].b64_json or data[].url)",
      });
    }

    pruneResults();
    results.set(requestId, {
      createdAt: Date.now(),
      status: { status: "completed", requestId, images },
    });
    return { status: "completed", requestId, statusUrl: "", cancelUrl: "" };
  }

  function status(requestId: string): GenerationStatus {
    const stored = results.get(requestId);
    if (!stored) {
      throw new PlatformError(404, {
        detail: "Custom generation result not found (it may have expired; generate again)",
      });
    }
    return stored.status;
  }

  return { submitImage, status };
}

function extractImages(payload: unknown): Array<{ url: string }> {
  const data = asRecord(payload).data;
  if (!Array.isArray(data)) return [];
  const images: Array<{ url: string }> = [];
  for (const item of data) {
    const record = asRecord(item);
    if (typeof record.b64_json === "string" && record.b64_json) {
      images.push({ url: `data:image/png;base64,${record.b64_json}` });
    } else if (typeof record.url === "string" && record.url) {
      images.push({ url: record.url });
    }
  }
  return images;
}

function pruneResults() {
  const cutoff = Date.now() - RESULT_TTL_MS;
  for (const [id, result] of results) {
    if (result.createdAt < cutoff) results.delete(id);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
