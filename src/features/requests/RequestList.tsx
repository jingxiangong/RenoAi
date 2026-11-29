"use client";

import Link from "next/link";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { RepairRequest } from "@/features/account-data/store";
import { useLocalStore, useSyncState } from "@/features/account-data/context";
import { EvidencePhoto } from "@/features/repair/project/EvidencePhoto";
import { analysisSourceLabel, priceDisplay } from "@/features/repair/project/report-presentation";

function route(item: RepairRequest) {
  if (item.status === "draft") return `/home?draft=${encodeURIComponent(item.id)}`;
  if (item.status === "ready") return `/repair/${item.id}/result`;
  if (item.status === "analysing") return `/repair/${item.id}/processing`;
  if (item.status === "review") return `/repair/${item.id}/review`;
  return `/repair/${item.id}/clarify`;
}

function RequestCard({ item, onDelete }: { item: RepairRequest; onDelete: (item: RepairRequest) => void }) {
  const localStore = useLocalStore();
  const brief = item.analysis?.problem_brief;
  const property = localStore.property(item.property_id);
  const title = brief
    ? `${brief.location} ${brief.affected_item.toLowerCase()}`
    : item.category_hint || item.description.slice(0, 42) || "New repair";
  const locationLine = property ? `${property.home_type} · ${property.name}` : "Home unavailable";
  const photo = item.evidence.photos[0];
  const pricing = item.project && priceDisplay(item.project.pricing, item.project.source);
  const duration = item.project?.repair.estimated_duration;

  return (
    <article className="requests-card">
      <Link className="requests-card-link" href={route(item)}>
        {photo
          ? <EvidencePhoto className="requests-card-photo" requestId={item.id} photo={photo} alt="Repair evidence" />
          : <div className="requests-card-photo requests-card-photo-placeholder" aria-hidden />}
        <div className="requests-card-body">
          <div className="requests-card-heading">
            <h2>{title}</h2>
            <p>{locationLine}</p>
          </div>
          <div className="requests-card-meta">
            {pricing
              ? <><span>{pricing.reason ? "Estimate unavailable" : pricing.range}</span>{duration && <span>{duration}</span>}</>
              : <span>{item.status.replaceAll("_", " ")}</span>}
            {item.project && <span>{analysisSourceLabel(item.project.source)}</span>}
          </div>
        </div>
      </Link>
      <button
        className="requests-delete"
        type="button"
        aria-label={`Delete ${title}`}
        title="Delete request"
        onClick={() => onDelete(item)}
      >
        <Trash2 aria-hidden size={16} strokeWidth={1.8} />
      </button>
    </article>
  );
}

export function RequestList() {
  const localStore = useLocalStore();
  const syncState = useSyncState();
  const [items, setItems] = useState<RepairRequest[]>([]);
  useEffect(() => {
    const sync = () => setItems(localStore.requests());
    sync();
    return localStore.subscribe(sync);
  }, [localStore]);

  function deleteRequest(item: RepairRequest) {
    const title = item.analysis?.problem_brief.affected_item || item.category_hint || "this request";
    if (!window.confirm(`Delete ${title}? This cannot be undone.`)) return;
    localStore.deleteRequest(item.id);
  }

  if (!items.length) return <div className="requests-empty" role="status">{syncState.loading ? "Loading your repair briefs…" : syncState.error ?? "No saved repair briefs yet."}</div>;
  return <div className="requests-list">{items.map((item) => <RequestCard item={item} key={item.id} onDelete={deleteRequest} />)}</div>;
}
