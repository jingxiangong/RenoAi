"use client";

import { ChevronLeft } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocalStore } from "@/features/account-data/context";
import { useRepairRequest } from "../use-repair-request";
import { UserProjectView } from "./UserProjectView";

export function ResultPage({ requestId }: { requestId: string }) {
  const router = useRouter();
  const localStore = useLocalStore();
  const [request, , sync] = useRepairRequest(requestId);
  const property = request && localStore.property(request.property_id);

  function goBack() {
    const previousPageIsInApp = document.referrer
      ? new URL(document.referrer).origin === window.location.origin
      : false;
    if (previousPageIsInApp) router.back();
    else router.push("/requests");
  }

  return (
    <main className="result-brief-page">
      <div className="result-back-row no-print">
        <button className="result-back-button" type="button" aria-label="Go back" onClick={goBack}>
          <ChevronLeft aria-hidden size={24} strokeWidth={1.8} />
        </button>
      </div>
      {request?.project
        ? <UserProjectView project={request.project} description={request.description} category={request.category_hint} propertyName={property?.name} />
        : <div className="result-brief-empty" role="status">{sync.loading ? "Loading your repair brief…" : sync.error ?? "Project not found or still processing."}</div>}
    </main>
  );
}
