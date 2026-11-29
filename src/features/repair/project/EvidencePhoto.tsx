"use client";

import { useEffect, useState } from "react";
import { useLocalStore } from "@/features/account-data/context";
import type { MediaItem } from "@/schemas/project-brief.schema";
import { requestPrivateMedia } from "../private-media";

type SignedPhoto = { url: string; expiresAt: string };

export function EvidencePhoto({ requestId, photo, alt, className, openable = false }: {
  requestId: string;
  photo: MediaItem;
  alt: string;
  className?: string;
  openable?: boolean;
}) {
  const { scope } = useLocalStore();
  const path = photo.storage_path;
  const [signed, setSigned] = useState<(SignedPhoto & { key: string }) | null>();
  const [retry, setRetry] = useState(0);
  const key = `${scope}:${requestId}:${path}`;
  const link = signed?.key === key ? signed : undefined;

  useEffect(() => {
    if (!scope || !path) return;
    const accountScope = scope;
    const controller = new AbortController();
    let renew: number | undefined;

    async function load() {
      try {
        const link = await requestPrivateMedia<SignedPhoto>("PATCH", accountScope, { requestId, path }, controller.signal);
        if (controller.signal.aborted) return;
        const expiresIn = Date.parse(link.expiresAt) - Date.now();
        setSigned({ ...link, key });
        if (openable && Number.isFinite(expiresIn) && expiresIn > 0) {
          renew = window.setTimeout(load, Math.max(5_000, expiresIn - 15_000));
        }
      } catch {
        if (!controller.signal.aborted) setSigned(null);
      }
    }

    void load();
    return () => {
      controller.abort();
      window.clearTimeout(renew);
    };
  }, [key, openable, scope, path, requestId, retry]);

  if (!link || !path) {
    return openable
      ? <button type="button" className={`evidence-retry ${className ?? ""}`} disabled={!path || !scope || signed === undefined} onClick={() => setRetry((value) => value + 1)} aria-label={`Refresh ${alt.toLowerCase()}`}>{path && scope && signed === undefined ? "Loading photo…" : "Photo unavailable"}</button>
      : <span className={className} aria-hidden />;
  }

  // Keep private signed URLs out of Next's shared image optimizer.
  // eslint-disable-next-line @next/next/no-img-element
  const image = <img className={className} src={link.url} alt={alt} referrerPolicy="no-referrer" onError={() => {
    setSigned(null);
    if (retry === 0) setRetry(1);
  }} />;
  return openable ? <button className="evidence-photo-button" type="button" aria-label={`Open ${alt.toLowerCase()}`} onClick={() => {
    if (Date.parse(link.expiresAt) > Date.now()) {
      window.open(link.url, "_blank", "noopener,noreferrer");
      return;
    }
    setSigned(null);
    setRetry((value) => value + 1);
  }}>{image}</button> : image;
}
