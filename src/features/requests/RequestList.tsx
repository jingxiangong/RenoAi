"use client";

import Link from "next/link";
import { Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DeleteConfirmationDialog } from "@/components/DeleteConfirmationDialog";
import { useLocalStore, useSyncState } from "@/features/account-data/context";
import { clearClarificationDraft } from "@/features/repair/brief/clarification-draft";
import { EvidencePhoto } from "@/features/repair/evidence/EvidencePhoto";
import { analysisSourceLabel, priceDisplay } from "@/features/repair/project/report-presentation";
import type { Property } from "@/schemas/property.schema";
import type { RepairRequest } from "@/schemas/repair-request.schema";

type RequestEntry = { item: RepairRequest; property?: Property };

function route(item: RepairRequest) {
  if (item.status === "draft") return `/home?draft=${encodeURIComponent(item.id)}`;
  if (item.status === "ready") return `/repair/${item.id}/result`;
  if (item.status === "analysing") return `/repair/${item.id}/processing`;
  if (item.status === "review") return `/repair/${item.id}/review`;
  return `/repair/${item.id}/clarify`;
}

function RequestCard({ item, property, onDelete }: RequestEntry & { onDelete: (item: RepairRequest) => void }) {
  const brief = item.analysis?.problem_brief;
  const title = brief
    ? `${brief.location} ${brief.affected_item.toLowerCase()}`
    : item.category_hint || item.description.slice(0, 42) || "New repair";
  const locationLine = property ? `${property.home_type} · ${property.name}` : "Home unavailable";
  const photo = item.evidence.photos[0];
  const pricing = item.project && priceDisplay(item.project.pricing, item.project.source);
  const duration = item.project?.repair.estimated_duration;

  return (
    <article className="requests-card">
      <Link className="requests-card-link" href={route(item)} prefetch={false}>
        {photo
          ? <EvidencePhoto className="requests-card-photo" requestId={item.id} photo={photo} alt="" deferUntilVisible />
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
            {item.project && <span>{analysisSourceLabel(item.project.source, item.project.assessment_method)}</span>}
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
  const [entries, setEntries] = useState<RequestEntry[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<RepairRequest | null>(null);
  const [deleteError, setDeleteError] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sync = () => {
      const homes = new Map(localStore.properties().map((property) => [property.id, property]));
      setEntries(localStore.requests().map((item) => ({ item, property: homes.get(item.property_id) })));
    };
    sync();
    return localStore.subscribe(sync);
  }, [localStore]);

  function confirmDelete() {
    if (!deleteTarget) return;
    if (!localStore.deleteRequest(deleteTarget.id)) {
      setDeleteError("The repair could not be deleted. Reload your saved requests and try again.");
      return;
    }
    clearClarificationDraft(localStore.scope, deleteTarget.id);
    setDeleteTarget(null);
    requestAnimationFrame(() => listRef.current?.focus());
  }

  return (
    <>
      <div ref={listRef} tabIndex={-1}>
        {entries.length
          ? <div className="requests-list">{entries.map((entry) => <RequestCard {...entry} key={entry.item.id} onDelete={(item) => {
            setDeleteError("");
            setDeleteTarget(item);
          }} />)}</div>
          : <div className="empty-state" role="status">{syncState.loading ? "Loading your repair briefs…" : syncState.error ?? "No saved repair briefs yet."}</div>}
      </div>
      {deleteTarget && <DeleteConfirmationDialog
        title="Delete request?"
        description={<>This will permanently remove <strong>{deleteTarget.analysis?.problem_brief.affected_item || deleteTarget.category_hint || "this request"}</strong> and any saved report and photos.</>}
        confirmLabel="Delete request"
        error={deleteError}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
      />}
    </>
  );
}
