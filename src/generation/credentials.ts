export const PLATFORM_KEY_COOKIE = "api_key";

export const PLATFORM_KEY_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
  maxAge: 60 * 60 * 24 * 30,
};

export class MissingCredentialsError extends Error {
  constructor() {
    super("FreeLLMAPI unified key is not configured on this server");
    this.name = "MissingCredentialsError";
  }
}

export type ProviderKind = "higgsfield" | "custom";

export type StoredCredentials = {
  provider: ProviderKind;
  apiKey: string;
  /** Custom endpoint only: OpenAI-compatible base URL, e.g. https://host/v1 */
  baseUrl?: string;
  /** Custom endpoint only: auth header name (default "Authorization") */
  headerName?: string;
  /** Custom endpoint only: auth header value prefix (default "Bearer") */
  headerPrefix?: string;
  /** Custom endpoint only: image model id sent to /images/generations (default "auto") */
  imageModel?: string;
  /** Custom endpoint only: video model id sent to /videos/generations (default "auto") */
  videoModel?: string;
};

export function encodeCredentials(credentials: StoredCredentials): string {
  return JSON.stringify(credentials);
}

export function decodeCredentials(raw: string | undefined): StoredCredentials | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return normalizeCredentials(parsed);
  } catch {
    return null;
  }
}

export function parseCredentialInput(data: unknown): StoredCredentials {
  const credentials = normalizeCredentials(data);
  if (!credentials) throw new Error("Enter an API key");
  return credentials;
}

function normalizeCredentials(data: unknown): StoredCredentials | null {
  if (data === null || typeof data !== "object" || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  const apiKeyRaw = record.apiKey ?? record.api_key;
  if (typeof apiKeyRaw !== "string" || !apiKeyRaw.trim()) return null;
  const apiKey = apiKeyRaw.trim();
  const provider = record.provider === "custom" ? "custom" : "higgsfield";

  if (provider === "higgsfield") {
    return { provider, apiKey: requireIdAndSecret(apiKey) };
  }

  const baseUrl = typeof record.baseUrl === "string" ? record.baseUrl.trim().replace(/\/$/, "") : "";
  if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) {
    throw new Error("Enter a valid base URL, e.g. https://your-host/v1");
  }
  const headerName =
    typeof record.headerName === "string" && record.headerName.trim()
      ? record.headerName.trim()
      : "Authorization";
  if (!/^[A-Za-z0-9-]+$/.test(headerName)) throw new Error("Invalid header name");
  const headerPrefix =
    typeof record.headerPrefix === "string" ? record.headerPrefix.trim() : "Bearer";
  const imageModel =
    typeof record.imageModel === "string" && record.imageModel.trim()
      ? record.imageModel.trim()
      : "auto";
  const videoModel =
    typeof record.videoModel === "string" && record.videoModel.trim()
      ? record.videoModel.trim()
      : "auto";
  return { provider, apiKey, baseUrl, headerName, headerPrefix, imageModel, videoModel };
}

export function toAuthorizationHeader(apiKey: string): string {
  return `Key ${requireIdAndSecret(apiKey)}`;
}

export function toCustomAuthHeader(credentials: StoredCredentials): {
  name: string;
  value: string;
} {
  const name = credentials.headerName || "Authorization";
  const prefix = credentials.headerPrefix ?? "Bearer";
  return { name, value: prefix ? `${prefix} ${credentials.apiKey}` : credentials.apiKey };
}

function requireIdAndSecret(apiKey: string): string {
  const colon = apiKey.indexOf(":");
  if (colon <= 0 || colon === apiKey.length - 1) {
    throw new Error("API key must be id:secret");
  }
  return apiKey;
}
