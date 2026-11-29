"use client";

import { useEffect, useRef, useState } from "react";
import { useLocalStore } from "@/features/account-data/context";
import type { MediaItem } from "@/schemas/project-brief.schema";
import { requestPrivateMedia } from "../private-media";

type SignedPhoto = { url: string; expiresAt: string };

export function EvidencePhoto({ requestId, photo, alt, className, openable = false, deferUntilVisible = false }: {
  requestId: string;
  photo: MediaItem;
  alt: string;
  className?: string;
  openable?: boolean;
  deferUntilVisible?: boolean;
}) {
  const { scope } = useLocalStore();
  const path = photo.storage_path;
  const placeholder = useRef<HTMLSpanElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [read, setRead] = useState<{ key: string; link: SignedPhoto | null; error?: string }>();
  const [retry, setRetry] = useState(0);
  const key = `${scope}:${requestId}:${path}`;
  const shouldLoad = !deferUntilVisible || nearViewport;
  const currentRead = read?.key === key ? read : undefined;
  const link = currentRead?.link;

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
    void requestPrivateMedia<SignedPhoto>("PATCH", scope, { requestId, path }, controller.signal)
      .then((link) => {
        if (!/^https?:\/\//i.test(link.url) || !Number.isFinite(Date.parse(link.expiresAt))) throw new Error("Invalid photo link.");
        if (!controller.signal.aborted) setRead({ key, link });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setRead({ key, link: null, error: error instanceof Error ? error.message : "Photo unavailable" });
      });
    return () => controller.abort();
  }, [key, scope, path, requestId, retry, shouldLoad]);

  function refresh() {
    setRead(undefined);
    setRetry((value) => value + 1);
  }

  // Keep private signed URLs out of Next's shared image optimizer.
  // eslint-disable-next-line @next/next/no-img-element
  const image = link && <img className={className} src={link.url} alt={alt} referrerPolicy="no-referrer" onError={() => {
    if (retry === 0) refresh();
    else setRead({ key, link: null, error: "Photo unavailable" });
  }} />;
  if (!openable) return image || <span ref={placeholder} className={className} aria-hidden />;

  const canRead = Boolean(scope && path);
  const loading = canRead && link === undefined;
  const label = link ? `Open ${alt.toLowerCase()}` : loading ? `Loading ${alt.toLowerCase()}` : canRead ? `Retry ${alt.toLowerCase()}` : `${alt} unavailable`;
  return <button className="evidence-photo-button" type="button" aria-label={label} aria-disabled={!canRead || loading} aria-busy={loading} onClick={() => {
    if (!canRead || loading) return;
    if (link && Date.parse(link.expiresAt) > Date.now()) {
      window.open(link.url, "_blank", "noopener,noreferrer");
      return;
    }
    refresh();
  }}>{image || <span ref={placeholder} className={`evidence-retry ${className ?? ""}`} aria-live="polite">{loading ? "Loading photo…" : currentRead?.error || "Photo unavailable"}</span>}</button>;
}
