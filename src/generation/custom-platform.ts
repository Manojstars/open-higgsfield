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
 * status() call that follows.
 *
 * Video generation (POST {baseUrl}/videos/generations) returns the finished
 * MP4 in one bounded request that can run for minutes, so submit() starts
 * the request in the background and status() reports "processing" until
 * the bytes arrive. Results live in this server process (single-instance
 * self-host design) and are dropped after polling.
 */

type StoredResult = {
  status: GenerationStatus;
  createdAt: number;
};

const results = new Map<string, StoredResult>();
const RESULT_TTL_MS = 30 * 60 * 1000;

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
  model?: string;
  aspectRatio?: string;
  batchSize?: number;
  referenceImageUrl?: string;
  referenceImageUrls?: string[];
};

export type CustomVideoInput = {
  prompt: string;
  model?: string;
  aspectRatio?: string;
  duration?: number;
  imageUrl?: string;
  audio?: boolean;
};

/**
 * Server-side calls run inside our cotax container, which cannot hairpin
 * through the public Tailscale Funnel route for our own host. Rewrite our
 * funnel origin to the tailnet address the engine actually binds.
 */
export function internalBaseUrl(baseUrl: string): string {
  return baseUrl.replace(
    /^https:\/\/cotax\.tail0f1e05\.ts\.net(?=\/|$)/,
    "http://100.74.45.120:3001",
  );
}

export function createCustomClient(credentials: StoredCredentials) {
  const baseUrl = internalBaseUrl((credentials.baseUrl ?? "").replace(/\/$/, ""));
  const auth = toCustomAuthHeader(credentials);
  const imageModel = credentials.imageModel || "auto";
  const videoModel = credentials.videoModel || "auto";

  async function submitImage(input: CustomSubmitInput): Promise<QueuedGeneration> {
    const requestId = `custom-${crypto.randomUUID()}`;
    const body: Record<string, unknown> = {
      model: input.model || imageModel,
      prompt: input.prompt,
      n: Math.min(Math.max(input.batchSize ?? 1, 1), 4),
      response_format: "b64_json",
    };
    const size = input.aspectRatio ? SIZE_BY_ASPECT[input.aspectRatio] : undefined;
    if (size) body.size = size;
    const references = (input.referenceImageUrls?.length
      ? input.referenceImageUrls
      : input.referenceImageUrl
        ? [input.referenceImageUrl]
        : []
    ).slice(0, 4);
    if (references.length === 1) body.image = references[0];
    else if (references.length > 1) body.image = references;

    /* Failures are stored as a failed status instead of thrown: production
       builds mask thrown server-action errors, which would hide the real
       reason from the studio. */
    const fail = (message: string): QueuedGeneration => {
      pruneResults();
      results.set(requestId, {
        createdAt: Date.now(),
        status: { status: "failed", requestId, error: message },
      });
      return { status: "failed", requestId, statusUrl: "", cancelUrl: "" };
    };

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
      if (!response.ok) {
        return fail(`Custom endpoint error ${response.status}: ${errorDetail(payload)}`);
      }
    } catch (caught) {
      return fail(
        `Could not reach custom endpoint: ${caught instanceof Error ? caught.message : String(caught)}`,
      );
    }

    const images = extractImages(payload);
    if (!images.length) {
      return fail("Custom endpoint returned no image (expected data[].b64_json or data[].url)");
    }

    pruneResults();
    results.set(requestId, {
      createdAt: Date.now(),
      status: { status: "completed", requestId, images },
    });
    return { status: "completed", requestId, statusUrl: "", cancelUrl: "" };
  }

  async function submitVideo(input: CustomVideoInput): Promise<QueuedGeneration> {
    const requestId = `custom-${crypto.randomUUID()}`;
    pruneResults();
    results.set(requestId, {
      createdAt: Date.now(),
      status: { status: "processing", requestId },
    });

    const body: Record<string, unknown> = {
      model: input.model || videoModel,
      prompt: input.prompt,
    };
    if (input.aspectRatio === "16:9" || input.aspectRatio === "9:16") {
      body.aspect_ratio = input.aspectRatio;
    }
    if (typeof input.duration === "number" && input.duration >= 1 && input.duration <= 120) {
      body.duration = Math.round(input.duration);
    }
    /* Uploaded references arrive as data: URLs; generated ones as https.
       Both go through — an adapter that cannot use a start frame answers
       with its own clear error, which the studio surfaces. */
    if (input.imageUrl && /^(https?:\/\/|data:image\/)/i.test(input.imageUrl)) {
      body.image = input.imageUrl;
    }
    if (typeof input.audio === "boolean") body.audio = input.audio;

    void (async () => {
      try {
        const response = await fetch(`${baseUrl}/videos/generations`, {
          method: "POST",
          headers: {
            [auth.name]: auth.value,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          const payload = await readJson(response);
          throw new PlatformError(response.status, payload);
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!bytes.length) throw new PlatformError(502, { detail: "Custom endpoint returned an empty video" });
        const contentType = response.headers.get("content-type") || "video/mp4";
        results.set(requestId, {
          createdAt: Date.now(),
          status: {
            status: "completed",
            requestId,
            video: { url: `data:${contentType};base64,${bytes.toString("base64")}` },
          },
        });
      } catch (caught) {
        results.set(requestId, {
          createdAt: Date.now(),
          status: {
            status: "failed",
            requestId,
            error:
              caught instanceof Error
                ? caught.message
                : `Video generation failed: ${String(caught)}`,
          },
        });
      }
    })();

    return { status: "processing", requestId, statusUrl: "", cancelUrl: "" };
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

  return { submitImage, submitVideo, status };
}

function errorDetail(payload: unknown): string {
  const record = asRecord(payload);
  const error = asRecord(record.error);
  if (typeof error.message === "string") return error.message;
  if (typeof record.detail === "string") return record.detail;
  if (typeof record.message === "string") return record.message;
  return typeof payload === "string" ? payload.slice(0, 200) : "request failed";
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
