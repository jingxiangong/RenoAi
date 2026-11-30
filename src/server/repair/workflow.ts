import "server-only";

import { createHash } from "node:crypto";
import type { ProblemBrief } from "@/schemas/problem-brief.schema";
import { RepairRequestSchema, type RepairRequest } from "@/schemas/repair-request.schema";
import { getAccountProperty, getAccountRequest } from "@/server/account-data/repository";
import type { authenticateAccount } from "@/server/account";
import { getAnalysisAvailability } from "@/server/ai/config";
import { loadModelImages } from "@/server/ai/model-images";
import { beginQwenDispatch, claimRepairOperation, finishRepairOperation, RetryablePreparationError, type OperationOutcome, type ProviderReceipt, type QwenStage } from "@/server/ai/qwen-quota";
import { RepairApiError } from "@/server/http/repair-error";
import { createRenoPrivateSupabase, privateCloudConfigured } from "@/server/supabase";
import { createProblemAnalysis, demoMode, makeProject, type AnalysisMode } from "./assessment";
import type {
  ClarificationInput,
  ConfirmationInput,
  ExtractionInput,
  FinalAnalysisInput,
} from "./inputs";
import { checkLocalConfirmation, createLocalConfirmation } from "./local-confirmation";
import { executeClaimedOperation, type RepairOperationRequest } from "./operation";
import { hazardAssessment, problemSafetyText } from "./safety";

type Account = ReturnType<typeof authenticateAccount>;

function revisionRequired(revision: number | undefined) {
  if (!revision) throw new RepairApiError(400, "Save your repair before continuing.");
  return revision;
}

function localDemoOnly() {
  const { mode, available } = getAnalysisAvailability();
  if (mode !== "demo" || !available) {
    throw new RepairApiError(503, "The private cloud configuration is unavailable.");
  }
}

function assertSameRequest(id: string, problem: ProblemBrief) {
  if (id !== problem.request_id) throw new RepairApiError(400, "The brief does not match this repair.");
}

function parseSavedRequest(value: unknown) {
  const request = RepairRequestSchema.safeParse(value);
  if (!request.success) throw new RepairApiError(502, "The saved analysis record could not be read.");
  return request.data;
}

async function cloudOperation(
  input: ExtractionInput | ClarificationInput | FinalAnalysisInput,
  account: Account,
  stage: QwenStage,
  operation: RepairOperationRequest,
) {
  const revision = revisionRequired(input.revision);
  if (input.local) throw new RepairApiError(400, "Use the saved repair to continue.");
  assertCanPrepare(operation);
  const { ownerId, quotaId } = await (input.status_only
    ? account.getCloudIdentity()
    : account.getCloudAnalysisIdentity(operation.preparationSignal));
  const key = { ownerId, requestId: input.request_id, revision, stage };
  const answers = "answers" in input ? input.answers : undefined;
  const fingerprint = answers ? createHash("sha256").update(JSON.stringify(answers)).digest("hex") : "";
  if (input.status_only) {
    const outcome = await claimRepairOperation(key, {
      quotaId, fingerprint, source: "demo", usesModel: false, startAllowed: false,
      statusOnly: true, unavailableMessage: "No saved analysis is available for this revision.",
    });
    if (outcome.state === "claimed") throw new RepairApiError(503, "Analysis status is unavailable.");
    return savedOutcome(outcome);
  }

  assertCanPrepare(operation);
  const unavailable = () => new RepairApiError(503, "Saved repair data is temporarily unavailable.");
  const request = await getAccountRequest(ownerId, input.request_id).catch(() => { throw unavailable(); });
  if (!request) throw new RepairApiError(404, "This repair is no longer available.");
  assertCanPrepare(operation);
  const property = stage === "repair" ? null : await getAccountProperty(ownerId, request.property_id).catch(() => { throw unavailable(); });
  if (stage !== "repair" && !property) throw new RepairApiError(404, "The home for this repair no longer exists.");

  if (request.revision === revision && answers) {
    const questions = request.analysis?.missing_questions ?? [];
    if (answers.length !== questions.length || answers.some((answer, index) => answer.question !== questions[index])) {
      throw new RepairApiError(400, "These answers do not match the current questions.");
    }
  }

  assertCanPrepare(operation);
  const availability = getAnalysisAvailability();
  const source = request.analysis_source ?? availability.mode;
  const deterministicHazard = stage === "repair" && request.analysis &&
    hazardAssessment(problemSafetyText(request.analysis.problem_brief, request.description, clarificationAnswers(request)));
  const usesModel = source === "live" && !deterministicHazard;
  const startAllowed = !usesModel || (availability.mode === "live" && availability.available);
  const unavailableMessage = availability.paused
    ? "New model calls are paused."
    : "Live AI is unavailable. Check the server configuration before continuing.";
  let receipt: ProviderReceipt | undefined;

  const outcome = await executeClaimedOperation(
    () => claimRepairOperation(key, { quotaId, source, usesModel, fingerprint, startAllowed, unavailableMessage }),
    async (onUsage) => {
      assertCanPrepare(operation);
      const mode: AnalysisMode = source === "demo" ? demoMode : {
        source: "live",
        callbacks: {
          async beforeDispatch() {
            assertCanPrepare(operation);
            await beginQwenDispatch(key);
          },
          onUsage,
          onReceipt: (observed) => { receipt = observed; },
        },
      };
      if (stage === "repair") return finalUpdate(request, mode);
      if (!property) throw new RepairApiError(404, "The home for this repair no longer exists.");

      const prepareImages = stage === "extract" && request.evidence.photos.length
        ? () => loadModelImages(ownerId, request.id, operation.preparationSignal)
        : undefined;
      const analysis = await createProblemAnalysis({
        request_id: request.id,
        property,
        description: request.description,
        category_hint: request.category_hint,
        existing_problem_brief: stage === "clarify" ? request.analysis?.problem_brief : undefined,
        clarification_history: answers,
      }, mode, stage, prepareImages);

      return {
        status: analysis.is_complete ? "review" : "collecting_info",
        analysis_stage: analysis.is_complete ? "review" : "clarify",
        brief_version: (request.brief_version ?? 0) + 1,
        analysis_source: source,
        analysis,
        ...(answers ? { clarification_history: answers } : {}),
      };
    },
    (result, usage) => finishRepairOperation(key, result, usage, receipt),
  );

  return savedOutcome(outcome);
}

function savedOutcome(outcome: OperationOutcome) {
  return outcome.state === "complete"
    ? { state: "complete" as const, request: parseSavedRequest(outcome.request) }
    : outcome;
}

function assertCanPrepare({ signal, preparationSignal }: RepairOperationRequest) {
  if (signal.aborted) throw new RetryablePreparationError(409, "The analysis was stopped before dispatch.");
  if (preparationSignal.aborted) throw new RetryablePreparationError(503, "Preparing this analysis took too long. Try again shortly.");
}

function clarificationAnswers(request: RepairRequest) {
  return request.clarification_history?.map(({ answer }) => answer);
}

async function finalUpdate(request: RepairRequest, mode: AnalysisMode) {
  if (!request.analysis || !request.confirmation || request.confirmation.brief_version !== request.brief_version) {
    throw new RepairApiError(409, "Confirm the current brief before starting final analysis.");
  }
  const project = await makeProject({
    problem: request.analysis.problem_brief,
    description: request.description,
    mode,
    evidence: request.evidence,
    confirmation: request.confirmation,
    clarificationAnswers: clarificationAnswers(request),
  });
  return { status: "ready", analysis_stage: "complete", analysis_source: mode.source, project };
}

export async function extractRepair(input: ExtractionInput, account: Account, operation: RepairOperationRequest) {
  if (privateCloudConfigured()) return cloudOperation(input, account, "extract", operation);
  localDemoOnly();
  if (input.status_only) throw new RepairApiError(404, "Local Demo keeps its completed results on this device.");
  if (!input.local || input.revision) throw new RepairApiError(400, "The repair description is required.");
  const analysis = await createProblemAnalysis({ request_id: input.request_id, ...input.local }, demoMode, "extract");
  return { state: "local" as const, analysis };
}

export async function clarifyRepair(input: ClarificationInput, account: Account, operation: RepairOperationRequest) {
  if (privateCloudConfigured()) return cloudOperation(input, account, "clarify", operation);
  localDemoOnly();
  if (input.status_only) throw new RepairApiError(404, "Local Demo keeps its completed results on this device.");
  if (!input.local || input.revision) throw new RepairApiError(400, "The current repair brief is required.");
  assertSameRequest(input.request_id, input.local.existing_problem_brief);
  const analysis = await createProblemAnalysis({
    request_id: input.request_id,
    ...input.local,
    clarification_history: input.answers,
  }, demoMode, "clarify");
  return { state: "local" as const, analysis };
}

export async function confirmRepair(input: ConfirmationInput, account: Account, operation: RepairOperationRequest) {
  if (privateCloudConfigured()) {
    if (input.local) throw new RepairApiError(400, "Use the saved repair to continue.");
    const revision = revisionRequired(input.revision);
    assertCanPrepare(operation);
    const { ownerId } = await account.getCloudAnalysisIdentity(operation.preparationSignal);
    assertCanPrepare(operation);
    const { data, error } = await createRenoPrivateSupabase().rpc("reno_confirm_repair_brief", {
      p_owner_id: ownerId,
      p_request_id: input.request_id,
      p_revision: revision,
    }).abortSignal(AbortSignal.timeout(5_000));
    if (error) throw new RepairApiError(503, "The confirmation could not be saved. Check the current repair and retry.");
    if (data?.state === "not_found") throw new RepairApiError(404, "This repair or its home is no longer available.");
    if (data?.state !== "complete") throw new RepairApiError(409, "This repair changed. Review the current version before confirming.");
    return { state: "complete" as const, request: parseSavedRequest(data.request) };
  }

  localDemoOnly();
  if (!input.local || input.revision) throw new RepairApiError(400, "The current repair brief is required.");
  assertSameRequest(input.request_id, input.local.problem);
  const confirmation = createLocalConfirmation(account.scope, input.local.problem, input.local.brief_version);
  return { state: "local" as const, confirmation };
}

export async function analyseRepair(input: FinalAnalysisInput, account: Account, operation: RepairOperationRequest) {
  if (privateCloudConfigured()) return cloudOperation(input, account, "repair", operation);
  localDemoOnly();
  if (input.status_only) throw new RepairApiError(404, "Local Demo keeps its completed results on this device.");
  if (!input.local || input.revision) throw new RepairApiError(400, "Confirm the current repair brief before continuing.");
  const { problem, confirmation, description, clarification_answers } = input.local;
  assertSameRequest(input.request_id, problem);
  checkLocalConfirmation(account.scope, problem, confirmation);
  const project = await makeProject({
    problem, description, confirmation, mode: demoMode, evidence: { photos: [], videos: [] },
    clarificationAnswers: clarification_answers,
  });
  return { state: "local" as const, project };
}
