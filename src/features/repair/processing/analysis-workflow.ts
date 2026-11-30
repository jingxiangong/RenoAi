import type { LocalStore } from "@/features/account-data/store";
import { persistedAnalysisStage } from "@/lib/analysis-stage";
import type { ProblemAnalysis } from "@/schemas/problem-brief.schema";
import type { ProjectBrief } from "@/schemas/project-brief.schema";
import { RepairRequestSchema, type ClarificationAnswer, type RepairRequest } from "@/schemas/repair-request.schema";
import { postRepair } from "../api";

type AnalysisUpdate = {
  request: RepairRequest;
  destination: "result" | "review" | "clarify";
};

type OperationResult<T> =
  | { state: "pending" }
  | { state: "complete"; request: RepairRequest }
  | ({ state: "local" } & T);

type LocalConfirmation = NonNullable<RepairRequest["confirmation"]> & { proof: string };

function scopedStore(store: LocalStore) {
  if (!store.scope) throw new Error("Sign in with Google to continue.");
  return store.scope;
}

function applyCloudResult(store: LocalStore, value: unknown) {
  const request = RepairRequestSchema.parse(value);
  if (!store.acceptServerRequest(request)) throw new Error("This repair changed or was deleted. Open its current version to continue.");
  return request;
}

function applyLocalResult(store: LocalStore, previous: RepairRequest, value: RepairRequest) {
  if (!store.saveRequest(value, previous)) {
    throw new Error("The repair was changed, deleted, or could not be saved on this device.");
  }
  return value;
}

function destination(request: RepairRequest): AnalysisUpdate {
  const stage = persistedAnalysisStage(request);
  return { request, destination: stage === "complete" ? "result" : stage === "clarify" ? "clarify" : "review" };
}

async function waitForOperation<T>(
  endpoint: "/api/problem-brief" | "/api/clarify" | "/api/analyse",
  scope: string,
  input: object,
  fallback: string,
  signal?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(45_000);
  const waitSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let body = input;
  try {
    while (true) {
      const outcome = await postRepair<OperationResult<T>>(endpoint, scope, body, fallback, waitSignal);
      if (outcome.state !== "pending") return outcome;
      body = { ...input, status_only: true };
      await waitForStatusCheck(waitSignal);
    }
  } catch (error) {
    if (timeout.aborted && !signal?.aborted) {
      throw new Error("Analysis is taking longer than expected. Resume from your saved repair to check for a result.");
    }
    throw error;
  }
}

function waitForStatusCheck(signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, 2_500);
    function abort() {
      window.clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function localIntake(store: LocalStore, request: RepairRequest) {
  const property = store.property(request.property_id);
  if (!property) throw new Error("The home for this repair is unavailable.");
  return { property: { id: property.id, home_type: property.home_type }, description: request.description, category_hint: request.category_hint };
}

function withAnalysis(request: RepairRequest, analysis: ProblemAnalysis, answers?: ClarificationAnswer[]): RepairRequest {
  return {
    ...request,
    analysis,
    analysis_source: "demo",
    brief_version: (request.brief_version ?? 0) + 1,
    analysis_stage: analysis.is_complete ? "review" : "clarify",
    status: analysis.is_complete ? "review" : "collecting_info",
    ...(answers ? { clarification_history: answers } : {}),
  };
}

export async function runAnalysis(store: LocalStore, requestId: string, signal?: AbortSignal): Promise<AnalysisUpdate> {
  const scope = scopedStore(store);
  const request = await store.flushRequest(requestId);
  signal?.throwIfAborted();
  if (request.status === "draft") throw new Error("Submit this draft before starting analysis.");
  const stage = persistedAnalysisStage(request);
  const cloud = store.syncState().mode === "cloud";
  const input = { request_id: requestId, revision: cloud ? request.revision : undefined };

  if (stage === "final") {
    const confirmation = request.confirmation;
    if (!request.analysis || !confirmation || (!cloud && !confirmation.proof)) {
      throw new Error("Confirm the current repair brief before continuing.");
    }
    const outcome = await waitForOperation<{ project: ProjectBrief }>("/api/analyse", scope, {
      ...input,
      local: cloud ? undefined : {
        problem: request.analysis.problem_brief,
        description: request.description,
        confirmation,
        clarification_answers: request.clarification_history?.map(({ answer }) => answer),
      },
    }, "Analysis could not be completed.", signal);
    if (outcome.state === "complete") return destination(applyCloudResult(store, outcome.request));
    return destination(applyLocalResult(store, request, {
      ...request, status: "ready", analysis_stage: "complete", analysis_source: "demo", project: outcome.project,
    }));
  }

  if (stage !== "extract") return destination(request);
  const outcome = await waitForOperation<{ analysis: ProblemAnalysis }>("/api/problem-brief", scope, {
    ...input,
    local: cloud ? undefined : localIntake(store, request),
  }, "Unable to prepare your brief.", signal);
  if (outcome.state === "complete") return destination(applyCloudResult(store, outcome.request));
  return destination(applyLocalResult(store, request, withAnalysis(request, outcome.analysis)));
}

export async function clarifyAnalysis(store: LocalStore, requestId: string, answers: ClarificationAnswer[], signal?: AbortSignal): Promise<AnalysisUpdate> {
  const scope = scopedStore(store);
  const request = await store.flushRequest(requestId);
  signal?.throwIfAborted();
  if (persistedAnalysisStage(request) !== "clarify") return destination(request);
  if (!request.analysis) throw new Error("The current repair brief is missing.");
  const cloud = store.syncState().mode === "cloud";
  const outcome = await waitForOperation<{ analysis: ProblemAnalysis }>("/api/clarify", scope, {
    request_id: requestId,
    revision: cloud ? request.revision : undefined,
    answers,
    local: cloud ? undefined : { ...localIntake(store, request), existing_problem_brief: request.analysis.problem_brief },
  }, "We couldn't update the brief.", signal);
  if (outcome.state === "complete") return destination(applyCloudResult(store, outcome.request));
  return destination(applyLocalResult(store, request, withAnalysis(request, outcome.analysis, answers)));
}

export async function confirmAnalysis(store: LocalStore, requestId: string): Promise<RepairRequest> {
  const scope = scopedStore(store);
  const request = await store.flushRequest(requestId);
  const stage = persistedAnalysisStage(request);
  if (stage === "final" || stage === "complete") return request;
  if (!request.analysis || (stage !== "review" && stage !== "clarify")) {
    throw new Error("The current repair brief is unavailable.");
  }

  const cloud = store.syncState().mode === "cloud";
  const briefVersion = request.brief_version ?? 1;
  const outcome = await postRepair<Exclude<OperationResult<{ confirmation: LocalConfirmation }>, { state: "pending" }>>("/api/confirm", scope, {
    request_id: requestId,
    revision: cloud ? request.revision : undefined,
    local: cloud ? undefined : { problem: request.analysis.problem_brief, brief_version: briefVersion },
  }, "We couldn't confirm the repair brief.");
  if (outcome.state === "complete") return applyCloudResult(store, outcome.request);
  return applyLocalResult(store, request, {
    ...request, confirmation: outcome.confirmation, brief_version: briefVersion, status: "analysing", analysis_stage: "final",
  });
}
