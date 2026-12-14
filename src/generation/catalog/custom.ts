import type { ModelEntry } from "./types";

/**
 * Models served by a custom OpenAI-compatible endpoint (this fork's
 * FreeLLMAPI router). The entry id after the "custom/<surface>/" prefix is
 * the model id sent to the endpoint — FreeLLMAPI media endpoints take the
 * bare provider model id (e.g. "@cf/black-forest-labs/flux-1-schnell",
 * "cogvideox-flash"); "auto" lets the endpoint pick. These entries only
 * generate when a Custom endpoint credential is saved — with a Higgsfield
 * key they stop with a clear message.
 */

const IMAGE_ASPECT = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] as const;
const VIDEO_ASPECT = ["16:9", "9:16"] as const;

function customImage(endpointModel: string, label: string): ModelEntry {
  return {
    id: `custom/image/${endpointModel}`,
    surface: "image",
    label,
    roles: { reference: 4, video: 1, audio: 1 },
    settings: {
      aspectRatio: { type: "enum", values: IMAGE_ASPECT, default: "1:1" },
      batchSize: { type: "range", min: 1, max: 4, default: 1 },
    },
  };
}

function customVideo(endpointModel: string, label: string): ModelEntry {
  return {
    id: `custom/video/${endpointModel}`,
    surface: "video",
    label,
    roles: { start: 1, reference: 2, video: 1, audio: 1 },
    settings: {
      aspectRatio: { type: "enum", values: VIDEO_ASPECT, default: "16:9" },
      duration: { type: "range", min: 4, max: 10, default: 5 },
    },
  };
}

export const customModels: ModelEntry[] = [
  customImage("auto", "FreeLLMAPI Auto · Image"),
  customImage("@cf/black-forest-labs/flux-1-schnell", "FLUX.1 Schnell · FreeLLMAPI"),
  customImage("@cf/black-forest-labs/flux-2-dev", "FLUX.2 Dev · FreeLLMAPI"),
  customImage("@cf/black-forest-labs/flux-2-klein-9b", "FLUX.2 Klein 9B · FreeLLMAPI"),
  customImage("@cf/black-forest-labs/flux-2-klein-4b", "FLUX.2 Klein 4B · FreeLLMAPI"),
  customImage("@cf/leonardo/phoenix-1.0", "Leonardo Phoenix 1.0 · FreeLLMAPI"),
  customImage("@cf/leonardo/lucid-origin", "Leonardo Lucid Origin · FreeLLMAPI"),
  customImage("flux-2-flex", "FLUX.2 Flex · FreeLLMAPI"),
  customImage("realvisxl-5.0", "RealVisXL 5.0 · FreeLLMAPI"),
  customImage("cogview-3-flash", "CogView-3 Flash · FreeLLMAPI"),
  customImage("sana", "Sana · FreeLLMAPI"),
  customVideo("auto", "FreeLLMAPI Auto · Video"),
  customVideo("cogvideox-flash", "CogVideoX-Flash · FreeLLMAPI"),
];

export function isCustomModelId(id: string): boolean {
  return id.startsWith("custom/");
}

export function endpointModelFromId(id: string): string {
  return id.replace(/^custom\/(image|video)\//, "");
}
