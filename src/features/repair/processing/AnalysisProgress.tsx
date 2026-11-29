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
  const job = useRef<{ attempt: number; controller: AbortController; promise: ReturnType<typeof runAnalysis> } | null>(null);
  const unmount = useRef<number | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [operationError, setOperationError] = useState("");
  const hasRequest = Boolean(item);
  const isFinal = item?.analysis_stage === "final" || item?.analysis_stage === "complete";
  const source = item?.analysis_source ?? item?.project?.source ?? mode;
  const error = operationError || (!hasRequest && !sync.loading ? sync.error ?? "Request not found." : "");

  useEffect(() => {
    window.clearTimeout(unmount.current);
    return () => {
      // Strict Mode remounts the effect immediately. Stop polling only once this view has gone away.
      unmount.current = window.setTimeout(() => job.current?.controller.abort(), 0);
    };
  }, []);

  useEffect(() => {
    if (!hasRequest || sync.loading) return;
    let active = true;
    if (job.current?.attempt !== attempt) {
      const controller = new AbortController();
      job.current = { attempt, controller, promise: runAnalysis(localStore, requestId, controller.signal) };
    }
    const { promise, controller } = job.current;
    void promise
      .then(({ destination }) => { if (active) router.replace(`/repair/${requestId}/${destination}`); })
      .catch((reason: unknown) => {
        if (active && !controller.signal.aborted) setOperationError(reason instanceof Error ? reason.message : "Analysis could not be completed.");
      });

    return () => { active = false; };
  }, [attempt, hasRequest, localStore, requestId, router, sync.loading]);

  const firstPhoto = item?.evidence.photos[0];
  const backTo = isFinal ? `/repair/${requestId}/review` : "/requests";
  const heading = error ? "Analysis paused" : sync.loading ? "Loading your repair request" : isFinal ? "Preparing your repair plan" : "Preparing your repair brief";

  function stopWaiting() {
    job.current?.controller.abort();
    router.replace("/requests");
  }

  return (
    <main className="brief-shell ai-processing-shell">
      <header className="ai-detect-header">
        <Image src="/brand/renoai-mark.png" alt="RenoAI" width={38} height={38} priority />
        <span className="ai-detect-edit" aria-hidden><SquarePen size={22} strokeWidth={1.8} /></span>
      </header>
      <section className="ai-processing-content" aria-live="polite">
        <div className="ai-detect-message">
          <p>{item?.description || "Preparing your repair request..."}</p>
        </div>
        <div className="ai-detect-card">
          <div className="ai-detect-photo">
            {firstPhoto && <EvidencePhoto requestId={requestId} photo={firstPhoto} alt="Repair evidence" />}
            {!error && <i className="ai-scan-line" aria-hidden />}
          </div>
          <p className="ai-processing-mode">{analysisSourceLabel(source, item?.project?.assessment_method)}</p>
          <h1>{heading}</h1>
          {error ? (
            <div className="ai-processing-error" role="alert">
              <p>{error}</p>
              {hasRequest && <button className="secondary-btn" type="button" onClick={() => {
                setOperationError("");
                setAttempt((value) => value + 1);
              }}>Resume analysis</button>}
              <button className="secondary-btn" type="button" onClick={() => router.replace(backTo)}>
                {isFinal ? "Back to review" : "Saved requests"}
              </button>
            </div>
          ) : (
            <>
              <div className="ai-progress-dots" aria-hidden><i /><i /><i /></div>
              {hasRequest && !sync.loading && <div className="ai-processing-stop">
                {source === "live" && <p>A request already sent may finish after you leave.</p>}
                <button className="secondary-btn" type="button" onClick={stopWaiting}>Stop waiting</button>
              </div>}
            </>
          )}
        </div>
      </section>
    </main>
  );
}
