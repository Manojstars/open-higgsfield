/**
 * Self-hosted uploads for this fork.
 *
 * The upstream studio uploads to Vercel Blob, which this deployment does not
 * have. Instead, files become data URLs in the browser: images are downscaled
 * and re-encoded, videos yield poster/frame stills. The FreeLLMAPI media
 * endpoints accept data: URLs directly as image inputs, so a data URL is all
 * the reference pipeline needs — no upload server, no public URL, and the
 * bytes never leave the visitor's browser until a generation is submitted.
 */

const MAX_IMAGE_DIMENSION = 2048;
const MAX_DATA_URL_CHARS = 12 * 1024 * 1024;
const MAX_VIDEO_BYTES = 64 * 1024 * 1024;

export async function uploadMedia(file: File): Promise<{ url: string }> {
  const kind = kindOf(file);
  if (kind === "image") {
    return { url: await imageFileToDataUrl(file) };
  }
  if (kind === "video") {
    const frames = await extractVideoFrames(file, 1);
    if (!frames.length) throw new Error("Could not read a frame from that video");
    return { url: frames[0]! };
  }
  if (file.size > 25 * 1024 * 1024) {
    throw new Error("That audio file is over 25 MB — trim it or export a smaller clip");
  }
  return { url: withMime(await fileToDataUrl(file), mimeOf(file)) };
}

/** MIME type can arrive empty from some pickers; the extension still knows. */
function kindOf(file: File): "image" | "video" | "audio" {
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  if (file.type.startsWith("image/")) return "image";
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (["mp4", "mov", "webm", "mkv", "avi"].includes(extension)) return "video";
  if (["wav", "mp3", "m4a", "ogg", "flac", "aac"].includes(extension)) return "audio";
  return "image";
}

function mimeOf(file: File): string {
  if (file.type) return file.type;
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const byExtension: Record<string, string> = {
    wav: "audio/wav",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    ogg: "audio/ogg",
    flac: "audio/flac",
    aac: "audio/aac",
  };
  return byExtension[extension] ?? "application/octet-stream";
}

function withMime(dataUrl: string, mime: string): string {
  return dataUrl.startsWith("data:;") ? `data:${mime};${dataUrl.slice(6)}` : dataUrl;
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read that file"));
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("Could not read that file"));
    reader.readAsDataURL(file);
  });
}

/** Downscale to a sane reference size and re-encode, so a 12 MP phone photo
    does not ride into every generation request at full weight. PNG keeps its
    format (transparency survives); everything else becomes JPEG. */
export async function imageFileToDataUrl(file: File): Promise<string> {
  const bitmap = await loadBitmap(file);
  try {
    const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable in this browser");
    context.drawImage(bitmap, 0, 0, width, height);
    const keepPng = file.type === "image/png";
    let dataUrl = keepPng ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.9);
    if (dataUrl.length > MAX_DATA_URL_CHARS) {
      dataUrl = canvas.toDataURL("image/jpeg", 0.8);
    }
    if (dataUrl.length > MAX_DATA_URL_CHARS) {
      throw new Error("That image is too large even after downscaling — try a smaller file");
    }
    return dataUrl;
  } finally {
    bitmap.close();
  }
}

/** Still frames spread across the clip, so a reference video can be shown to
    a vision model (and reused as start/reference frames) without uploading
    the video itself anywhere. */
export async function extractVideoFrames(file: File, count = 4): Promise<string[]> {
  if (file.size > MAX_VIDEO_BYTES) {
    throw new Error("That video is over 64 MB — trim it or export a smaller clip");
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = objectUrl;
    await waitForEvent(video, "loadedmetadata", 15000);
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const fractions =
      count <= 1 || duration === 0 ? [0.1] : [0.08, 0.35, 0.62, 0.88].slice(0, count);
    const frames: string[] = [];
    for (const fraction of fractions) {
      const frame = await captureFrame(video, duration * fraction);
      if (frame) frames.push(frame);
    }
    return frames;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function captureFrame(video: HTMLVideoElement, time: number): Promise<string | null> {
  try {
    video.currentTime = Math.max(0, Math.min(time, Math.max(0, video.duration - 0.05)));
    await waitForEvent(video, "seeked", 10000);
    const scale = Math.min(1, 1024 / Math.max(video.videoWidth || 1, video.videoHeight || 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((video.videoWidth || 640) * scale));
    canvas.height = Math.max(1, Math.round((video.videoHeight || 360) * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return null;
  }
}

function waitForEvent(target: HTMLVideoElement, event: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out reading that video (${event})`));
    }, timeoutMs);
    const onEvent = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("That video could not be decoded by this browser"));
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      target.removeEventListener(event, onEvent);
      target.removeEventListener("error", onError);
    };
    target.addEventListener(event, onEvent);
    target.addEventListener("error", onError);
  });
}

async function loadBitmap(file: File): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch {
    /* Some formats (notably HEIC in a few browsers) refuse ImageBitmap; the
       <img> decode path covers more of them. */
    const objectUrl = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = objectUrl;
      await image.decode();
      return await createImageBitmap(image);
    } catch {
      throw new Error("That image format could not be decoded — try JPEG, PNG or WebP");
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
