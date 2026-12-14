"use client";

import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { describeReferenceImages, transcribeReferenceAudio } from "@/generation/actions";
import type { MediaItem, MediaRole, ModelEntry } from "@/generation/catalog";
import { useImageMedia, useVideoMedia } from "@/generation/stores/media";
import { extractVideoFrames, uploadMedia } from "@/generation/upload";

import { ROLE_ACCEPT, ROLE_LABELS, ROLE_TAGS, rolesOf } from "./data";
import { AudioIcon, CloseIcon, VideoIcon } from "./icons";
import { kindOfFile, loadUploads, mergeUploads, rememberUpload, saveUploads, type UploadRecord } from "./uploads";

function useMedia(model: ModelEntry) {
  const imageMedia = useImageMedia();
  const videoMedia = useVideoMedia();
  return model.surface === "image" ? imageMedia : videoMedia;
}

export interface MediaTray {
  roles: MediaRole[];
  /** The current surface's attachments, so the picker can derive its own caps
      from the same list the strip below renders. */
  items: MediaItem[];
  /** Every file this browser has sent to Blob, newest first. */
  uploads: UploadRecord[];
  /** The URL of the last file uploaded from the picker. It goes onto the shelf
      and into the panel's selection, not onto the plane — the panel stages the
      whole set and one press applies it. */
  staged: string | null;
  uploading: boolean;
  allFull: boolean;
  /** Hidden file input; render it once inside the composer. */
  input: ReactNode;
  /** Set the role the next file takes, then open the OS picker. */
  begin: (role: MediaRole) => void;
  /** Make the role's inputs exactly these URLs — the picker hands back the set
      it edited, so one press both attaches and detaches. */
  apply: (role: MediaRole, urls: string[]) => void;
}

export function useMediaTray(
  model: ModelEntry,
  onError: (message: string | null) => void,
  onDescribe?: (description: string, fileName: string, kind: "video" | "audio" | "image") => void,
): MediaTray {
  const media = useMedia(model);
  const [uploading, setUploading] = useState(false);
  const [uploads, setUploads] = useState<UploadRecord[]>([]);
  const [staged, setStaged] = useState<string | null>(null);
  const [uploadsLoaded, setUploadsLoaded] = useState(false);
  const roleRef = useRef<MediaRole>("reference");
  const inputRef = useRef<HTMLInputElement>(null);

  /* Read once, then write back on every change — the same order history takes,
     and for the same reason: writing before the read has landed would persist
     the empty initial value over the stored shelf. */
  useEffect(() => {
    let live = true;
    void loadUploads()
      .then((rows) => {
        if (!live) return;
        setUploads((current) => mergeUploads(rows, current));
        setUploadsLoaded(true);
      })
      .catch(() => {
        if (live) setUploadsLoaded(true);
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (uploadsLoaded) void saveUploads(uploads);
  }, [uploadsLoaded, uploads]);

  const roles = rolesOf(model);
  const counts: Record<string, number> = {};
  for (const role of roles) {
    counts[role] = media.items.filter((item) => item.role === role).length;
  }
  const allFull = roles.length > 0 && roles.every((role) => counts[role]! >= (model.roles[role] ?? 0));

  async function onFile(file: File | undefined) {
    if (!file) return;
    onError(null);
    setUploading(true);
    try {
      if (kindOfFile(file) === "video") {
        await onVideoFile(file);
        return;
      }
      const uploaded = await uploadMedia(file);
      /* The file outlives this run: it joins the shelf the picker offers, so a
         reference used once can be reached again without a second upload. */
      setStaged(uploaded.url);
      setUploads((prev) =>
        rememberUpload(prev, {
          id: crypto.randomUUID(),
          url: uploaded.url,
          kind: kindOfFile(file),
          name: file.name,
          createdAt: Date.now(),
        }),
      );
    } catch (caught) {
      onError(
        caught instanceof Error
          ? `Upload failed — ${caught.message}.`
          : "Upload failed. Retry, or drop the file and generate from the prompt alone.",
      );
    } finally {
      setUploading(false);
    }
  }

  /* A reference video is understood through its frames: stills join the
     shelf as attachable images, the first frame is staged for the picker,
     and a vision model reads the frames so the prompt can carry what the
     clip shows — subject, motion, setting, style. */
  async function onVideoFile(file: File) {
    const frames = await extractVideoFrames(file, 4);
    if (!frames.length) throw new Error("Could not read any frame from that video");
    const now = Date.now();
    setUploads((prev) => {
      let next = rememberUpload(prev, {
        id: crypto.randomUUID(),
        url: frames[0]!,
        kind: "video",
        name: file.name,
        createdAt: now,
      });
      frames.forEach((frame, index) => {
        next = rememberUpload(next, {
          id: crypto.randomUUID(),
          url: frame,
          kind: "image",
          name: `${file.name} · frame ${index + 1}`,
          createdAt: now - index,
        });
      });
      return next;
    });
    setStaged(frames[0]!);
    if (onDescribe) {
      try {
        const description = await describeReferenceImages(frames);
        onDescribe(description, file.name, "video");
      } catch (caught) {
        onError(
          caught instanceof Error
            ? `Video frames saved, but describing them failed — ${caught.message}. You can still attach a frame as a reference.`
            : "Video frames saved, but describing them failed. You can still attach a frame as a reference.",
        );
      }
    }
  }

  /* accept is set on the element rather than through state: the picker opens in
     the same tick as the choice, before React could re-render it. */
  function begin(role: MediaRole) {
    const element = inputRef.current;
    if (!element) return;
    roleRef.current = role;
    element.accept = ROLE_ACCEPT[role];
    element.click();
  }

  const input = (
    <input
      ref={inputRef}
      type="file"
      hidden
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        void onFile(file);
      }}
    />
  );

  /* A replace, not an append: the panel edits one role's whole set, so what it
     hands back decides both what arrives and what leaves. Rows whose URL
     survives keep their id, and with it their place in the strip. */
  function apply(role: MediaRole, urls: string[]) {
    const keep = new Set(urls);
    const held = new Set<string>();
    for (const item of media.items) {
      if (item.role !== role) continue;
      if (keep.has(item.url)) held.add(item.url);
      else media.remove(item.id);
    }
    for (const url of urls) {
      if (!held.has(url)) {
        media.add({ id: crypto.randomUUID(), url, role });
        void understand(role, url);
      }
    }
  }

  /* References the generator cannot consume directly are translated into
     prompt language the moment they are attached: audio is transcribed on
     either surface, and a still attached to a video run is described (the
     free video model is text-to-video, so words are how it sees). Image
     runs skip this — there the reference conditions the edit directly. */
  const understoodRef = useRef<Set<string>>(new Set());
  async function understand(role: MediaRole, url: string) {
    if (!onDescribe) return;
    const key = `${role}:${url.slice(0, 64)}:${url.length}`;
    if (understoodRef.current.has(key)) return;
    const name = uploads.find((upload) => upload.url === url)?.name ?? "reference";
    try {
      if (role === "audio" && url.startsWith("data:audio/")) {
        understoodRef.current.add(key);
        onDescribe(await transcribeReferenceAudio(url, name), name, "audio");
      } else if (
        model.surface === "video" &&
        (role === "reference" || role === "start") &&
        url.startsWith("data:image/")
      ) {
        understoodRef.current.add(key);
        onDescribe(await describeReferenceImages([url], "image"), name, "image");
      }
    } catch (caught) {
      onError(
        caught instanceof Error
          ? `Reference attached, but reading it failed — ${caught.message}.`
          : "Reference attached, but reading it failed.",
      );
    }
  }

  return { roles, items: media.items, uploads, staged, uploading, allFull, input, begin, apply };
}

/** Attached inputs, above the prompt — the frames read before the words do. */
export function MediaStrip({ model }: { model: ModelEntry }) {
  const media = useMedia(model);
  const items = media.items.filter((item) => model.roles[item.role]);
  if (items.length === 0) return null;

  return (
    <ul className="ohf-strip">
      {items.map((item) => (
        <li key={item.id} className="ohf-strip-item">
          <span className="ohf-strip-tile">
            {item.role === "audio" || item.role === "video" ? (
              <span className="ohf-strip-glyph">
                {item.role === "audio" ? <AudioIcon size={20} /> : <VideoIcon size={20} />}
              </span>
            ) : (
              /* Blob-hosted user upload; next/image would proxy an arbitrary
                 remote host for a 56px thumb. */
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                className="ohf-strip-thumb"
                src={item.url}
                alt=""
                onError={(event) => {
                  event.currentTarget.style.visibility = "hidden";
                }}
              />
            )}
            <span className="ohf-strip-tag">{ROLE_TAGS[item.role]}</span>
          </span>
          <button
            type="button"
            className="ohf-strip-remove"
            aria-label={`Remove ${ROLE_LABELS[item.role].toLowerCase()}`}
            onClick={() => media.remove(item.id)}
          >
            <CloseIcon size={10} />
          </button>
        </li>
      ))}
    </ul>
  );
}
