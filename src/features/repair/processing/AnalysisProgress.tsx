"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { SquarePen } from "lucide-react";
import { useLocalStore } from "@/features/account-data/context";
import { EvidencePhoto } from "../project/EvidencePhoto";
import { analysisSourceLabel } from "../project/report-presentation";
import { useRepairRequest } from "../use-repair-request";
import { runAnalysis } from "./analysis-workflow";

export function AnalysisProgress({ requestId, mode }: { requestId: string; mode: "demo" | "live" }) {
  const localStore = useLocalStore();
  const router = useRouter();
  const [item, , sync] = useRepairRequest(requestId);
  const job = useRef<{ attempt: number; promise: ReturnType<typeof runAnalysis> } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [operationError, setOperationError] = useState("");
  const hasRequest = Boolean(item);
  const isFinal = item?.analysis_stage === "final" || item?.analysis_stage === "complete";
  const error = operationError || (!hasRequest && !sync.loading ? sync.error ?? "Request not found." : "");

  useEffect(() => {
    if (!hasRequest || sync.loading) return;
    let active = true;
    if (job.current?.attempt !== attempt) job.current = { attempt, promise: runAnalysis(localStore, requestId) };
    void job.current.promise
      .then(({ destination }) => { if (active) router.replace(`/repair/${requestId}/${destination}`); })
      .catch((reason: unknown) => {
        if (active) setOperationError(reason instanceof Error ? reason.message : "Analysis could not be completed.");
      });

    return () => { active = false; };
  }, [attempt, hasRequest, localStore, requestId, router, sync.loading]);

  const firstPhoto = item?.evidence.photos[0];
  const backTo = isFinal ? `/repair/${requestId}/review` : "/requests";
  const heading = error ? "Analysis paused" : sync.loading ? "Loading your repair request" : isFinal ? "Preparing your repair plan" : "Preparing your repair brief";

  return (
    <main className="brief-shell ai-processing-shell">
      <header className="ai-detect-header">
        <Image src="/brand/renoai-mark.png" alt="RenoAI" width={38} height={38} priority />
        <span className="ai-detect-edit" aria-hidden><SquarePen size={22} strokeWidth={1.8} /></span>
      </header>
      <section className="ai-processing-content" aria-live="polite">
        <div className="ai-detect-message">
          {firstPhoto && <EvidencePhoto requestId={requestId} photo={firstPhoto} alt="Repair evidence" />}
          <p>{item?.description || "Preparing your repair request..."}</p>
        </div>
        <div className="ai-detect-card">
          <div className="ai-detect-photo" aria-hidden>
            {firstPhoto && <EvidencePhoto requestId={requestId} photo={firstPhoto} alt="" />}
            {!error && <i className="ai-scan-line" />}
          </div>
          <p className="ai-processing-mode">{analysisSourceLabel(item?.analysis_source ?? item?.project?.source ?? mode)}</p>
          <h1>{heading}</h1>
          {error ? (
            <div className="ai-processing-error" role="alert">
              <p>{error}</p>
              {hasRequest && <button className="secondary-btn" type="button" onClick={() => {
                setOperationError("");
                setAttempt((value) => value + 1);
              }}>Check status</button>}
              <button className="secondary-btn" type="button" onClick={() => router.replace(backTo)}>
                {isFinal ? "Back to review" : "Saved requests"}
              </button>
            </div>
          ) : (
            <>
              <div className="ai-progress-dots" aria-hidden><i /><i /><i /></div>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
