"use client";

import Link from "next/link";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Pencil } from "lucide-react";
import { useLocalStore } from "@/features/account-data/context";
import { MAX_BRIEF_FIELD_LENGTH, MAX_BRIEF_PROBLEM_LENGTH, type ProblemBrief } from "@/schemas/problem-brief.schema";
import { useRepairRequest } from "../use-repair-request";
import { confirmAnalysis } from "../processing/analysis-workflow";
import { RepairIntakeMessage } from "./RepairIntakeMessage";
import { ProblemBriefCard } from "./ProblemBriefCard";
import { clearClarificationDraft } from "./clarification-draft";

const editFields = [
  { field: "location", limit: MAX_BRIEF_FIELD_LENGTH, required: true },
  { field: "affected_item", limit: MAX_BRIEF_FIELD_LENGTH, required: true },
  { field: "observed_problem", limit: MAX_BRIEF_PROBLEM_LENGTH, required: true },
  { field: "duration", limit: MAX_BRIEF_FIELD_LENGTH, required: false },
  { field: "condition", limit: MAX_BRIEF_FIELD_LENGTH, required: false },
  { field: "customer_goal", limit: MAX_BRIEF_FIELD_LENGTH, required: true },
] as const;

export function ReviewBrief({ requestId }: { requestId: string }) {
  const localStore = useLocalStore();
  const router = useRouter();
  const [request, , sync] = useRepairRequest(requestId);
  const [draft, setDraft] = useState<ProblemBrief>();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const editButton = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const editBase = useRef<number | undefined>(undefined);

  if (!request?.analysis) {
    return (
      <main className="brief-shell analysis-review-page agent-flow-page">
        <div className="requests-empty" role="status">{sync.loading ? "Loading your repair brief…" : sync.error ?? "Request not found."}</div>
      </main>
    );
  }

  if (request.status === "ready") return (
    <main className="brief-shell analysis-review-page agent-flow-page">
      <Link className="secondary-btn" href={`/repair/${requestId}/result`}>View completed brief</Link>
    </main>
  );

  const { analysis, description, evidence } = request;
  const brief = analysis.problem_brief;

  function startEditing() {
    editBase.current = request?.brief_version;
    setError("");
    setDraft(brief);
  }

  function closeEditor() {
    setDraft(undefined);
    setError("");
    window.requestAnimationFrame(() => editButton.current?.focus());
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!request || !draft) return;
    if (editBase.current !== request.brief_version) {
      setError("This brief changed while you were editing. Cancel and open the latest brief before saving.");
      return;
    }
    const edited = { ...draft };
    for (const { field, required } of editFields) {
      const value = edited[field]?.trim() ?? "";
      if (required && !value) {
        setError("Fill in each required detail before saving.");
        return;
      }
      edited[field] = value;
    }
    const changed = editFields.some(({ field }) => (brief[field] || "") !== (edited[field] || ""));
    if (changed && !localStore.saveRequest({
      ...request,
      analysis: { ...analysis, problem_brief: edited },
      status: "review",
      analysis_stage: "review",
      brief_version: (request.brief_version ?? 0) + 1,
      confirmation: undefined,
    }, request)) {
      setError("Your changes could not be saved. Keep this page open and try again.");
      return;
    }
    closeEditor();
  }

  async function confirm() {
    if (draft || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await confirmAnalysis(localStore, requestId);
      clearClarificationDraft(localStore.scope, requestId);
      router.push(`/repair/${requestId}/processing`);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not confirm this brief.");
      setBusy(false);
      inFlight.current = false;
    }
  }

  return (
    <main className="brief-shell analysis-review-page agent-flow-page" data-node-id="104:192">
      <RepairIntakeMessage description={description} />
      <ProblemBriefCard
        variant="analysis"
        brief={brief}
        photos={evidence.photos}
        expanded={expanded}
        onToggle={() => setExpanded((value) => !value)}
        footer={!draft && (
          <div className="analysis-review-actions analysis-card-actions">
            <button ref={editButton} className="analysis-edit-button" type="button" disabled={busy} onClick={startEditing}><Pencil size={14} /> Edit</button>
            <button className="analysis-confirm-button" type="button" disabled={busy} onClick={confirm}>{busy ? "Confirming…" : "Continue"} <ArrowRight size={14} /></button>
          </div>
        )}
      />
      {error && <p className="clarification-error" role="alert">{error}</p>}
      {draft && (
        <form className="analysis-edit-panel" onSubmit={save} aria-label="Edit repair brief">
          {editFields.map(({ field, limit, required }, index) => (
            <label key={field}>
              <span>{field.replaceAll("_", " ")}</span>
              <textarea
                autoFocus={index === 0}
                rows={field === "observed_problem" ? 3 : 2}
                value={draft[field] || ""}
                maxLength={limit}
                required={required}
                onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
              />
            </label>
          ))}
          <div className="analysis-review-actions">
            <button className="analysis-edit-button" type="button" onClick={closeEditor}>Cancel</button>
            <button className="analysis-confirm-button" type="submit">Save changes</button>
          </div>
        </form>
      )}
    </main>
  );
}
