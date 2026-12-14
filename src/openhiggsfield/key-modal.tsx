"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  clearPlatformCredentials,
  getProviderInfo,
  savePlatformCredentials,
} from "@/generation/actions";

import { CloseIcon } from "./icons";

type ProviderKind = "higgsfield" | "custom";

export function KeyModal({
  configured,
  onClose,
  onSaved,
  onCleared,
}: {
  configured: boolean;
  onClose: () => void;
  onSaved: () => void;
  onCleared: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [provider, setProvider] = useState<ProviderKind>("higgsfield");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://cotax.tail0f1e05.ts.net/v1");
  const [headerName, setHeaderName] = useState("Authorization");
  const [headerPrefix, setHeaderPrefix] = useState("Bearer");
  const [imageModel, setImageModel] = useState("auto");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    ref.current?.showModal();
    panelRef.current?.focus();
    void getProviderInfo().then((info) => {
      if (info.provider === "custom") {
        setProvider("custom");
        if (info.baseUrl) setBaseUrl(info.baseUrl);
        if (info.imageModel) setImageModel(info.imageModel);
      }
    });
  }, []);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (provider === "custom") {
        await savePlatformCredentials({
          provider: "custom",
          api_key: apiKey,
          baseUrl,
          headerName,
          headerPrefix,
          imageModel,
        });
      } else {
        await savePlatformCredentials({ provider: "higgsfield", api_key: apiKey });
      }
      onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the key");
    } finally {
      setBusy(false);
    }
  }

  async function onClear() {
    setBusy(true);
    setError(null);
    try {
      await clearPlatformCredentials();
      setApiKey("");
      onCleared();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not remove the key");
    } finally {
      setBusy(false);
    }
  }

  const canSave =
    provider === "custom" ? Boolean(apiKey.trim() && baseUrl.trim()) : Boolean(apiKey.trim());

  return (
    <dialog
      ref={ref}
      aria-labelledby="ohf-keys-title"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      <div ref={panelRef} tabIndex={-1} className="ohf-dialog-panel ohf-keys-panel">
        <div className="ohf-keys-head">
          <div>
            <div id="ohf-keys-title" className="ohf-keys-title">
              API key
            </div>
            <p className="ohf-keys-copy">
              {configured
                ? "Credentials are saved in this browser. Enter new ones to replace them."
                : "Credentials stay in an httpOnly cookie on this site and are only sent to the endpoint you choose."}
            </p>
          </div>
          <button type="button" className="ohf-icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon size={13} />
          </button>
        </div>

        <form className="ohf-keys-form" onSubmit={(event) => void onSubmit(event)}>
          <div className="ohf-field">
            <div className="ohf-field-label">Provider</div>
            <div role="radiogroup" aria-label="Provider" style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                role="radio"
                aria-checked={provider === "higgsfield"}
                className={provider === "higgsfield" ? "ohf-keys-save" : "ohf-btn-quiet"}
                onClick={() => setProvider("higgsfield")}
              >
                Higgsfield
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={provider === "custom"}
                className={provider === "custom" ? "ohf-keys-save" : "ohf-btn-quiet"}
                onClick={() => setProvider("custom")}
              >
                Custom endpoint
              </button>
            </div>
          </div>

          {provider === "higgsfield" ? (
            <label className="ohf-field">
              <div className="ohf-field-label">Platform key (id:secret)</div>
              <input
                className="ohf-input ohf-input--mono"
                name="api_key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
            </label>
          ) : (
            <>
              <label className="ohf-field">
                <div className="ohf-field-label">Base URL</div>
                <input
                  className="ohf-input ohf-input--mono"
                  name="base_url"
                  type="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://your-host/v1"
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
              </label>
              <label className="ohf-field">
                <div className="ohf-field-label">API key</div>
                <input
                  className="ohf-input ohf-input--mono"
                  name="api_key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                />
              </label>
              <label className="ohf-field">
                <div className="ohf-field-label">Auth header name</div>
                <input
                  className="ohf-input ohf-input--mono"
                  name="header_name"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={headerName}
                  onChange={(event) => setHeaderName(event.target.value)}
                />
              </label>
              <label className="ohf-field">
                <div className="ohf-field-label">Auth header prefix</div>
                <input
                  className="ohf-input ohf-input--mono"
                  name="header_prefix"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Bearer"
                  value={headerPrefix}
                  onChange={(event) => setHeaderPrefix(event.target.value)}
                />
              </label>
              <label className="ohf-field">
                <div className="ohf-field-label">Image model</div>
                <input
                  className="ohf-input ohf-input--mono"
                  name="image_model"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="auto"
                  value={imageModel}
                  onChange={(event) => setImageModel(event.target.value)}
                />
              </label>
              <p className="ohf-keys-copy">
                Custom mode calls POST /images/generations on your endpoint (OpenAI-compatible).
                Image generation only; video still needs a Higgsfield key.
              </p>
            </>
          )}

          {error && (
            <div className="ohf-alert" role="alert">
              <span className="ohf-alert-text">{error}</span>
            </div>
          )}

          <div className="ohf-keys-actions">
            {configured && (
              <button type="button" className="ohf-btn-quiet" disabled={busy} onClick={() => void onClear()}>
                Remove key
              </button>
            )}
            <button type="submit" className="ohf-keys-save" disabled={busy || !canSave}>
              {busy ? "Saving…" : configured ? "Replace key" : "Save key"}
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
