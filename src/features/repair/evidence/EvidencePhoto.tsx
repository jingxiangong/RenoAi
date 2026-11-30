"use client";

import { useEffect, useRef, useState } from "react";
import { useLocalStore } from "@/features/account-data/context";
import type { MediaItem } from "@/schemas/project-brief.schema";
import { requestPrivateMedia } from "./private-media";

type SignedPhoto = { url: string; expiresAt: string };
export type EvidencePhotoStatus = "loading" | "ready" | "unavailable";

export function evidencePhotoKey(photo: MediaItem) {
  return `${photo.id}:${photo.storage_path ?? ""}`;
}

export function EvidencePhoto({ requestId, photo, alt, className, openable = false, deferUntilVisible = false, onStatusChange }: {
  requestId: string;
  photo: MediaItem;
  alt: string;
  className?: string;
  openable?: boolean;
  deferUntilVisible?: boolean;
  onStatusChange?: (photoKey: string, status: EvidencePhotoStatus) => void;
}) {
  const { scope } = useLocalStore();
  const path = photo.storage_path;
  const placeholder = useRef<HTMLSpanElement>(null);
  const viewer = useRef<HTMLDialogElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const [read, setRead] = useState<{ key: string; link: SignedPhoto | null; error?: string }>();
  const [retry, setRetry] = useState(0);
  const key = `${scope}:${requestId}:${path}`;
  const shouldLoad = !deferUntilVisible || nearViewport;
  const currentRead = read?.key === key ? read : undefined;
  const link = currentRead?.link;
  const photoKey = evidencePhotoKey(photo);
  const canRead = Boolean(scope && path);
  const status = !canRead || link === null ? "unavailable" : link && loadedUrl === link.url ? "ready" : "loading";

  useEffect(() => {
    if (shouldLoad || !placeholder.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(({ isIntersecting }) => isIntersecting)) {
        setNearViewport(true);
        observer.disconnect();
      }
    }, { rootMargin: "96px" });
    observer.observe(placeholder.current);
    return () => observer.disconnect();
  }, [shouldLoad]);

  useEffect(() => {
    if (!scope || !path || !shouldLoad) return;
    const controller = new AbortController();
    // Strict Mode cleans up its first effect before the signed-link request starts.
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void requestPrivateMedia<SignedPhoto>("PATCH", scope, { requestId, path }, controller.signal)
        .then((link) => {
          if (!/^https?:\/\//i.test(link.url) || !Number.isFinite(Date.parse(link.expiresAt))) throw new Error("Invalid photo link.");
          if (!controller.signal.aborted) setRead({ key, link });
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setRead({ key, link: null, error: error instanceof Error ? error.message : "Photo unavailable" });
        });
    });
    return () => controller.abort();
  }, [key, scope, path, requestId, retry, shouldLoad]);

  useEffect(() => {
    if (!link || status !== "loading") return;
    const timeout = window.setTimeout(() => setRead({ key, link: null, error: "Photo download timed out" }), 15_000);
    return () => window.clearTimeout(timeout);
  }, [key, link, status]);

  useEffect(() => {
    onStatusChange?.(photoKey, status);
  }, [onStatusChange, photoKey, status]);

  useEffect(() => {
    const dialog = viewer.current;
    if (!viewerOpen || !dialog || dialog.open) return;
    dialog.showModal();
  }, [viewerOpen]);

  function refresh() {
    setLoadedUrl(undefined);
    setRead(undefined);
    setRetry((value) => value + 1);
  }

  // Keep private signed URLs out of Next's shared image optimizer.
  // eslint-disable-next-line @next/next/no-img-element
  const image = link && <img className={className} src={link.url} alt={alt} referrerPolicy="no-referrer" onLoad={() => setLoadedUrl(link.url)} onError={() => {
    if (retry === 0) refresh();
    else setRead({ key, link: null, error: "Photo unavailable" });
  }} />;
  if (!openable) return image || <span ref={placeholder} className={className} aria-hidden />;

  const loading = status === "loading";
  const label = status === "ready" ? `Open ${alt.toLowerCase()}` : loading ? `Loading ${alt.toLowerCase()}` : canRead ? `Retry ${alt.toLowerCase()}` : `${alt} unavailable`;
  const fallBack = loading ? "Loading photo…" : currentRead?.error || "Photo unavailable";
  return (
    <div>
      <button className="evidence-photo-button" type="button" aria-label={label} aria-disabled={!canRead || loading} aria-busy={loading} onClick={() => {
        if (!canRead || loading) return;
        if (!link || Date.parse(link.expiresAt) <= Date.now()) refresh();
        if (link) setViewerOpen(true);
      }}>{image || <span ref={placeholder} className={`evidence-retry ${className ?? ""}`} aria-live="polite">{fallBack}</span>}</button>
      {viewerOpen && <dialog className="evidence-viewer no-print" ref={viewer} aria-label={alt} onClose={() => setViewerOpen(false)}>
        <button type="button" className="secondary-btn" onClick={() => viewer.current?.close()}>Close photo</button>
        {link
          // eslint-disable-next-line @next/next/no-img-element -- This URL is scoped to the signed-in account.
          ? <img src={link.url} alt={`${alt} enlarged`} referrerPolicy="no-referrer" />
          : <p role="status">{fallBack}</p>}
      </dialog>}
    </div>
  );
}
