"use client";

import { ChevronLeft } from "lucide-react";
import Link from "next/link";
import { useLocalStore } from "@/features/account-data/context";
import { useRepairRequest } from "../use-repair-request";
import { UserProjectView } from "./UserProjectView";

export function ResultPage({ requestId }: { requestId: string }) {
  const localStore = useLocalStore();
  const { request, sync } = useRepairRequest(requestId);
  const property = request && localStore.property(request.property_id);

  return (
    <main className="result-brief-page">
      <div className="result-back-row no-print">
        <Link className="result-back-button" href="/requests" prefetch={false} aria-label="Back to saved requests">
          <ChevronLeft aria-hidden size={24} strokeWidth={1.8} />
        </Link>
      </div>
      {request?.project
        ? <UserProjectView project={request.project} description={request.description} category={request.category_hint} propertyName={property?.name} />
        : <div className="empty-state" role="status">{sync.loading ? "Loading your repair brief…" : sync.error ?? "Project not found or still processing."}</div>}
    </main>
  );
}
