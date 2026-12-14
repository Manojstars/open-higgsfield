"use server";

import { cookies } from "next/headers";

import { getModel, parseSettings } from "./catalog";
import { endpointModelFromId, isCustomModelId } from "./catalog/custom";
import type { GenerationPlane } from "./catalog/types";
import {
  MissingCredentialsError,
  PLATFORM_KEY_COOKIE,
  PLATFORM_KEY_COOKIE_OPTIONS,
  decodeCredentials,
  encodeCredentials,
  parseCredentialInput,
  type ProviderKind,
  type StoredCredentials,
} from "./credentials";
import { createCustomClient, internalBaseUrl } from "./custom-platform";
import { createPlatformClient } from "./platform";
import type { StatusResult } from "./platform";
import { toPlatform } from "./to-platform";

export async function savePlatformCredentials(data: unknown) {
  const credentials = parseCredentialInput(data);
  const jar = await cookies();
  jar.set(PLATFORM_KEY_COOKIE, encodeCredentials(credentials), PLATFORM_KEY_COOKIE_OPTIONS);
}

export async function clearPlatformCredentials() {
  const jar = await cookies();
  jar.set(PLATFORM_KEY_COOKIE, "", { ...PLATFORM_KEY_COOKIE_OPTIONS, maxAge: 0 });
}

export async function hasPlatformCredentials() {
  return (await readStoredCredentials()) !== null;
}

export async function getProviderInfo(): Promise<{
  configured: boolean;
  provider: ProviderKind | null;
  baseUrl?: string;
  imageModel?: string;
  videoModel?: string;
}> {
  const stored = await readStoredCredentials();
  if (!stored) return { configured: false, provider: null };
  return {
    configured: true,
    provider: stored.provider,
    ...(stored.provider === "custom"
      ? { baseUrl: stored.baseUrl, imageModel: stored.imageModel, videoModel: stored.videoModel }
      : {}),
  };
}

export async function testCustomEndpoint(data: unknown): Promise<{
  ok: boolean;
  message: string;
  modelCount?: number;
}> {
  const credentials = parseCredentialInput(data);
  if (credentials.provider !== "custom" || !credentials.baseUrl) {
    return { ok: false, message: "Custom endpoint details are incomplete" };
  }
  const { toCustomAuthHeader } = await import("./credentials");
  const auth = toCustomAuthHeader(credentials);
  try {
    const response = await fetch(`${internalBaseUrl(credentials.baseUrl)}/models`, {
      headers: { [auth.name]: auth.value },
    });
    const payload = (await response.json().catch(() => null)) as {
      data?: unknown[];
      error?: { message?: string };
    } | null;
    if (!response.ok) {
      return {
        ok: false,
        message: `Endpoint replied ${response.status}${payload?.error?.message ? `: ${payload.error.message}` : ""}`,
      };
    }
    const count = Array.isArray(payload?.data) ? payload.data.length : undefined;
    return {
      ok: true,
      message: `Connected — endpoint answered with ${count ?? "its"} models`,
      ...(count !== undefined ? { modelCount: count } : {}),
    };
  } catch (caught) {
    return {
      ok: false,
      message: `Could not reach endpoint: ${caught instanceof Error ? caught.message : String(caught)}`,
    };
  }
}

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
  const jar = await cookies();
  const stored = decodeCredentials(jar.get(PLATFORM_KEY_COOKIE)?.value);
  if (stored) return stored;
  /* Server-configured unified key (this fork's FreeLLMAPI): when no key is
     saved in the browser, generation runs on the unified key from the
     server environment. A browser-saved key always wins. */
  const unifiedKey = process.env.FREELLMAPI_API_KEY;
  if (unifiedKey) {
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
  return null;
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
