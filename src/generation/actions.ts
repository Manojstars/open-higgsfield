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
    const reference =
      parsed.media.reference?.[0]?.url ?? parsed.media.start?.[0]?.url ?? undefined;
    return client.submitImage({
      prompt: parsed.prompt.text,
      ...(endpointModel ? { model: endpointModel } : {}),
      aspectRatio,
      batchSize:
        typeof parsed.settings.batchSize === "number"
          ? parsed.settings.batchSize
          : Number(parsed.settings.batchSize) || 1,
      ...(reference ? { referenceImageUrl: reference } : {}),
    });
  }

  const { path, body } = toPlatform(parsed);
  return createPlatformClient(credentials).submit(path, body);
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
