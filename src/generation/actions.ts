"use server";

import { getModel, parseSettings } from "./catalog";
import { endpointModelFromId, isCustomModelId } from "./catalog/custom";
import type { GenerationPlane } from "./catalog/types";
import { MissingCredentialsError, type StoredCredentials } from "./credentials";
import { createCustomClient } from "./custom-platform";
import { createPlatformClient } from "./platform";
import type { StatusResult } from "./platform";
import { toPlatform } from "./to-platform";

export async function submitGeneration(plane: GenerationPlane) {
  const credentials = await readCredentials();
  const model = getModel(plane.model);
  const parsed: GenerationPlane = {
    ...plane,
    settings: parseSettings(model, plane.settings),
  };

  if (credentials.provider === "custom") {
    const client = createCustomClient(credentials);
    const aspectRatio =
      typeof parsed.settings.aspectRatio === "string" ? parsed.settings.aspectRatio : undefined;
    const endpointModel = isCustomModelId(model.id) ? endpointModelFromId(model.id) : undefined;
    if (model.surface === "video") {
      const start = parsed.media.start?.[0]?.url ?? parsed.media.reference?.[0]?.url ?? undefined;
      return client.submitVideo({
        prompt: parsed.prompt.text,
        ...(endpointModel ? { model: endpointModel } : {}),
        aspectRatio,
        duration:
          typeof parsed.settings.duration === "number" ? parsed.settings.duration : undefined,
        ...(start ? { imageUrl: start } : {}),
        audio:
          typeof parsed.settings.generateAudio === "boolean"
            ? parsed.settings.generateAudio
            : typeof parsed.settings.sound === "boolean"
              ? parsed.settings.sound
              : undefined,
      });
    }
    const references = [
      ...(parsed.media.reference?.map((item) => item.url) ?? []),
      ...(parsed.media.start?.map((item) => item.url) ?? []),
    ].slice(0, 4);
    return client.submitImage({
      prompt: parsed.prompt.text,
      ...(endpointModel ? { model: endpointModel } : {}),
      aspectRatio,
      batchSize:
        typeof parsed.settings.batchSize === "number"
          ? parsed.settings.batchSize
          : Number(parsed.settings.batchSize) || 1,
      ...(references.length ? { referenceImageUrls: references } : {}),
    });
  }

  const { path, body } = toPlatform(parsed);
  return createPlatformClient(credentials).submit(path, body);
}

/**
 * Describe reference frames (extracted from an uploaded video, or stills) so
 * the prompt can carry what the AI should understand from them. Runs on the
 * same FreeLLMAPI router: a vision chat model reads the frames in order and
 * answers with subject, setting, motion and style in a few sentences.
 */
export async function describeReferenceImages(
  frames: string[],
  kind: "video" | "image" = "video",
): Promise<string> {
  const credentials = await readCredentials();
  if (credentials.provider !== "custom") {
    throw new Error("Reference description needs the FreeLLMAPI endpoint");
  }
  const usable = frames
    .filter((frame) => typeof frame === "string" && frame.startsWith("data:image/"))
    .slice(0, 4);
  if (!usable.length) throw new Error("No readable frames to describe");

  const { internalBaseUrl } = await import("./custom-platform");
  const { toCustomAuthHeader } = await import("./credentials");
  const baseUrl = internalBaseUrl(credentials.baseUrl.replace(/\/$/, ""));
  const auth = toCustomAuthHeader(credentials);
  const content = [
    {
      type: "text",
      text:
        kind === "image"
          ? "This is a reference image. Describe what a video/image generator " +
            "should understand from it: the subject, composition, setting, " +
            "lighting, colours and overall style. Answer in at most 80 words, " +
            "as one flowing description, no preamble."
          : "These are frames from one reference video, in order. Describe what a " +
            "video/image generator should understand from it: the subject and what " +
            "it does, the setting, camera movement, lighting, colours and overall " +
            "style. Answer in at most 80 words, as one flowing description, no " +
            "preamble.",
    },
    ...usable.map((frame) => ({ type: "image_url", image_url: { url: frame } })),
  ];

  let lastError = "vision model unavailable";
  for (const model of ["gemini-3.5-flash-lite", "moondream3-preview"]) {
    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { [auth.name]: auth.value, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content }],
          max_tokens: 220,
        }),
      });
      const payload = (await response.json().catch(() => null)) as {
        choices?: Array<{ message?: { content?: unknown } }>;
        error?: { message?: string };
      } | null;
      const text = payload?.choices?.[0]?.message?.content;
      if (response.ok && typeof text === "string" && text.trim()) return text.trim();
      lastError = payload?.error?.message ?? `vision model answered ${response.status}`;
    } catch (caught) {
      lastError = caught instanceof Error ? caught.message : String(caught);
    }
  }
  throw new Error(`Could not describe the reference: ${lastError}`);
}

/**
 * Transcribe a reference audio clip so its words can ride in the prompt —
 * a spoken brief, dialogue to echo, lyrics to illustrate. Runs on the same
 * FreeLLMAPI router (Whisper-class models) via /audio/transcriptions.
 */
export async function transcribeReferenceAudio(
  dataUrl: string,
  fileName: string,
): Promise<string> {
  const credentials = await readCredentials();
  if (credentials.provider !== "custom") {
    throw new Error("Audio transcription needs the FreeLLMAPI endpoint");
  }
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
  if (!match || !match[2]) throw new Error("That audio upload could not be read");
  const byExtension: Record<string, string> = {
    wav: "audio/wav",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    ogg: "audio/ogg",
    flac: "audio/flac",
    aac: "audio/aac",
    webm: "audio/webm",
  };
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
  const mime =
    match[1] && match[1] !== "application/octet-stream"
      ? match[1]
      : (byExtension[extension] ?? "audio/wav");
  const bytes = Buffer.from(match[3]!, "base64");
  if (!bytes.length) throw new Error("That audio upload is empty");
  if (bytes.length > 25 * 1024 * 1024) throw new Error("That audio file is over 25 MB");

  const { internalBaseUrl } = await import("./custom-platform");
  const { toCustomAuthHeader } = await import("./credentials");
  const baseUrl = internalBaseUrl(credentials.baseUrl.replace(/\/$/, ""));
  const auth = toCustomAuthHeader(credentials);
  const form = new FormData();
  form.append("model", "auto");
  form.append(
    "file",
    new Blob([new Uint8Array(bytes)], { type: mime }),
    fileName || "reference-audio.wav",
  );
  const response = await fetch(`${baseUrl}/audio/transcriptions`, {
    method: "POST",
    headers: { [auth.name]: auth.value },
    body: form,
  });
  const payload = (await response.json().catch(() => null)) as {
    text?: unknown;
    error?: { message?: string };
  } | null;
  if (response.ok && typeof payload?.text === "string" && payload.text.trim()) {
    return payload.text.trim();
  }
  throw new Error(
    `Could not transcribe the reference audio: ${
      payload?.error?.message ?? `transcription answered ${response.status}`
    }`,
  );
}

/** Every request in flight, answered in one round trip. Next dispatches server
    actions one at a time per client, so a poll per run would queue ahead of the
    next submit — the fan-out belongs on this side of the call, where it is
    genuinely parallel. */
export async function getGenerationStatuses(data: unknown): Promise<StatusResult[]> {
  const requestIds = parseRequestIds(data);
  const credentials = await readCredentials();
  if (credentials.provider === "custom") {
    const client = createCustomClient(credentials);
    return requestIds.map((requestId): StatusResult => {
      try {
        return { requestId, status: client.status(requestId) };
      } catch (caught) {
        return { requestId, error: caught instanceof Error ? caught.message : String(caught) };
      }
    });
  }
  const client = createPlatformClient(credentials);
  return Promise.all(
    requestIds.map(async (requestId): Promise<StatusResult> => {
      try {
        return { requestId, status: await client.status(requestId) };
      } catch (caught) {
        return { requestId, error: caught instanceof Error ? caught.message : String(caught) };
      }
    }),
  );
}

async function readStoredCredentials(): Promise<StoredCredentials | null> {
  /* The unified FreeLLMAPI key is embedded in the server environment —
     there is no visitor key option in this studio. */
  const unifiedKey = process.env.FREELLMAPI_API_KEY;
  if (!unifiedKey) return null;
  return {
    provider: "custom",
    apiKey: unifiedKey,
    baseUrl: process.env.FREELLMAPI_BASE_URL || "https://cotax.tail0f1e05.ts.net/v1",
    headerName: "Authorization",
    headerPrefix: "Bearer",
    imageModel: "auto",
    videoModel: "auto",
  };
}

async function readCredentials(): Promise<StoredCredentials & { baseUrl: string }> {
  const stored = await readStoredCredentials();
  if (!stored) throw new MissingCredentialsError();
  if (stored.provider === "custom") {
    if (!stored.baseUrl) throw new Error("Missing custom base URL");
    return { ...stored, baseUrl: stored.baseUrl };
  }
  const baseUrl = process.env.HF_API_BASE_URL;
  if (!baseUrl) throw new Error("Missing HF_API_BASE_URL");
  return { ...stored, baseUrl };
}

function parseRequestIds(data: unknown): string[] {
  const payload = asObject(data, "Invalid status payload");
  const requestIds = payload.requestIds;
  if (!Array.isArray(requestIds) || requestIds.length === 0) {
    throw new Error("Invalid request ids");
  }
  return requestIds.map((requestId) => {
    if (typeof requestId !== "string" || !requestId) throw new Error("Invalid request id");
    return requestId;
  });
}

function asObject(data: unknown, message: string): Record<string, unknown> {
  if (data === null || typeof data !== "object" || Array.isArray(data)) throw new Error(message);
  return data as Record<string, unknown>;
}
