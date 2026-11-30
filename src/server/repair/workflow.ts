import "server-only";

import { createHash } from "node:crypto";
import { LiveProblemAnalysisSchema, type ProblemAnalysis, type ProblemBrief } from "@/schemas/problem-brief.schema";
import type { ProjectBrief } from "@/schemas/project-brief.schema";
import { RepairRequestSchema, type RepairRequest } from "@/schemas/repair-request.schema";
import { LiveRepairResultSchema } from "@/schemas/repair-result.schema";
import { getAccountProperty, getAccountRequest } from "@/server/account-data/repository";
import type { authenticateAccount } from "@/server/account";
import { getAnalysisAvailability } from "@/server/ai/config";
import { loadModelImages } from "@/server/ai/model-images";
import { problemBriefSystemPrompt } from "@/server/ai/prompts/problem-brief";
import { repairAgentSystemPrompt } from "@/server/ai/prompts/repair-agent";
import { requestQwen, type QwenCallbacks } from "@/server/ai/qwen";
import { beginQwenDispatch, claimRepairOperation, finishRepairOperation, type OperationOutcome, type ProviderReceipt, type QwenStage } from "@/server/ai/qwen-quota";
import { RepairApiError } from "@/server/http/repair-error";
import { estimatePrice } from "@/server/pricing/engine";
import { createRenoPrivateSupabase, privateCloudConfigured } from "@/server/supabase";
import { demoAnalysis, demoRepair, hazardAssessment, problemSafetyText } from "./demo";
import type {
  ClarificationInput,
  ConfirmationInput,
  ExtractionInput,
  FinalAnalysisInput,
  ProblemAnalysisInput,
} from "./inputs";
import { checkLocalConfirmation, createLocalConfirmation } from "./local-confirmation";
import { executeClaimedOperation } from "./operation";

type Account = ReturnType<typeof authenticateAccount>;
type AnalysisMode = { source: "demo" } | { source: "live"; callbacks: QwenCallbacks };
const demoMode: AnalysisMode = { source: "demo" };

function briefForProvider({ request_id, property_id, ...problem }: ProblemBrief) {
  void request_id;
  void property_id;
  return problem;
}

function liveFollowUpQuestions({ problem_brief: brief, is_complete, missing_questions }: ProblemAnalysis) {
  // Keep the model's questions even if its completeness flag disagrees.
  if (missing_questions.length) return missing_questions;
  const unknown = (value: string) => value.toLowerCase() === "unknown";
  if (unknown(brief.affected_item)) return ["Which item needs attention?"];
  if (unknown(brief.observed_problem)) return ["What happened, and what is the item doing now?"];
  if (unknown(brief.customer_goal)) return ["What would you like to do next: repair it, replace it, or get advice?"];
  if (unknown(brief.location)) return ["Where in the home is the issue?"];
  return is_complete ? [] : ["What else should we know before deciding what work is needed?"];
}

async function createProblemAnalysis(
  input: ProblemAnalysisInput,
  mode: AnalysisMode,
  stage: "extract" | "clarify",
  images: string[] = [],
) {
  const analysis = mode.source === "demo" ? demoAnalysis(input) : await requestQwen({
    stage,
    schema: LiveProblemAnalysisSchema,
    system: stage === "clarify"
      ? `${problemBriefSystemPrompt}\nThis is the last clarification round. Keep unknown details as Unknown and return no questions.`
      : problemBriefSystemPrompt,
    input: {
      selected_property_type: input.property.home_type,
      description: input.description,
      selected_issue_type: input.category_hint,
      existing_problem_brief: input.existing_problem_brief && briefForProvider(input.existing_problem_brief),
      clarification_history: input.clarification_history,
    },
    images,
    callbacks: mode.callbacks,
  });

  const problem_brief = {
    ...analysis.problem_brief,
    request_id: input.request_id,
    property_id: input.property.id,
    property: input.property.home_type,
  };
  if (stage === "clarify") {
    return { problem_brief, is_complete: true, missing_questions: [] };
  }
  const missing_questions = mode.source === "live" ? liveFollowUpQuestions(analysis) : analysis.missing_questions;
  return { problem_brief, is_complete: missing_questions.length === 0, missing_questions };
}

async function makeProject({
  problem, description, mode, evidence, confirmation, clarificationAnswers,
}: {
  problem: ProblemBrief;
  description: string;
  mode: AnalysisMode;
  evidence: ProjectBrief["evidence"];
  confirmation: ProjectBrief["user_confirmation"];
  clarificationAnswers?: readonly string[];
}): Promise<ProjectBrief> {
  const { source } = mode;
  const hazard = hazardAssessment(problemSafetyText(problem, description, clarificationAnswers));
  const repair = hazard ?? (mode.source === "demo"
    ? demoRepair(problem, description)
    : await requestQwen({
        stage: "repair",
        schema: LiveRepairResultSchema,
        system: repairAgentSystemPrompt,
        input: briefForProvider(problem),
        callbacks: mode.callbacks,
      }));
  const pricing = await estimatePrice(problem, {
    mode: source, description, recommendedWork: repair.recommended_work, assessmentUrgency: repair.urgency,
  });
  return {
    request_id: problem.request_id,
    status: "ready",
    source,
    ...(hazard ? { assessment_method: "safety_rule" as const } : {}),
    problem,
    repair,
    pricing,
    evidence,
    user_confirmation: {
      confirmed: confirmation.confirmed,
      confirmed_at: confirmation.confirmed_at,
      brief_version: confirmation.brief_version,
    },
  };
}

function revisionRequired(revision: number | undefined) {
  if (!revision) throw new RepairApiError(400, "Save your repair before continuing.");
  return revision;
}

function localDemoOnly() {
  if (getAnalysisAvailability().mode !== "demo") {
    throw new RepairApiError(503, "Live AI needs the private cloud configuration.");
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
  signal: AbortSignal,
) {
  const revision = revisionRequired(input.revision);
  if (input.local) throw new RepairApiError(400, "Use the saved repair to continue.");
  assertClientWaiting(signal);
  const { ownerId, quotaId } = await account.getCloudIdentity();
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

  const unavailable = () => new RepairApiError(503, "Saved repair data is temporarily unavailable.");
  const request = await getAccountRequest(ownerId, input.request_id).catch(() => { throw unavailable(); });
  if (!request) throw new RepairApiError(404, "This repair is no longer available.");
  const property = await getAccountProperty(ownerId, request.property_id).catch(() => { throw unavailable(); });
  if (!property) throw new RepairApiError(404, "The home for this repair no longer exists.");

  if (request.revision === revision && answers) {
    const questions = request.analysis?.missing_questions ?? [];
    if (answers.length !== questions.length || answers.some((answer, index) => answer.question !== questions[index])) {
      throw new RepairApiError(400, "These answers do not match the current questions.");
    }
  }

  assertClientWaiting(signal);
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
      assertClientWaiting(signal);
      const mode: AnalysisMode = source === "demo" ? demoMode : {
        source: "live",
        callbacks: {
          async beforeDispatch() {
            assertClientWaiting(signal);
            await beginQwenDispatch(key);
            assertClientWaiting(signal);
          },
          onUsage,
          onReceipt: (observed) => { receipt = observed; },
        },
      };
      if (stage === "repair") return finalUpdate(request, mode);

      const images = source === "live" && stage === "extract"
        ? await loadModelImages(ownerId, request.id)
        : [];
      const analysis = await createProblemAnalysis({
        request_id: request.id,
        property,
        description: request.description,
        category_hint: request.category_hint,
        existing_problem_brief: stage === "clarify" ? request.analysis?.problem_brief : undefined,
        clarification_history: answers,
        clarification: answers?.map(({ question, answer }) => `${question}: ${answer}`).join("\n"),
      }, mode, stage, images);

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

function assertClientWaiting(signal: AbortSignal) {
  if (signal.aborted) throw new RepairApiError(409, "The analysis was stopped before dispatch.");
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

export async function extractRepair(input: ExtractionInput, account: Account, signal: AbortSignal) {
  if (privateCloudConfigured()) return cloudOperation(input, account, "extract", signal);
  localDemoOnly();
  if (input.status_only) throw new RepairApiError(404, "Local Demo keeps its completed results on this device.");
  if (!input.local || input.revision) throw new RepairApiError(400, "The repair description is required.");
  const analysis = await createProblemAnalysis({ request_id: input.request_id, ...input.local }, demoMode, "extract");
  return { state: "local" as const, analysis };
}

export async function clarifyRepair(input: ClarificationInput, account: Account, signal: AbortSignal) {
  if (privateCloudConfigured()) return cloudOperation(input, account, "clarify", signal);
  localDemoOnly();
  if (input.status_only) throw new RepairApiError(404, "Local Demo keeps its completed results on this device.");
  if (!input.local || input.revision) throw new RepairApiError(400, "The current repair brief is required.");
  assertSameRequest(input.request_id, input.local.existing_problem_brief);
  const analysis = await createProblemAnalysis({
    request_id: input.request_id,
    ...input.local,
    clarification_history: input.answers,
    clarification: input.answers.map(({ question, answer }) => `${question}: ${answer}`).join("\n"),
  }, demoMode, "clarify");
  return { state: "local" as const, analysis };
}

export async function confirmRepair(input: ConfirmationInput, account: Account) {
  if (privateCloudConfigured()) {
    if (input.local) throw new RepairApiError(400, "Use the saved repair to continue.");
    const revision = revisionRequired(input.revision);
    const { ownerId } = await account.getCloudIdentity();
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

export async function analyseRepair(input: FinalAnalysisInput, account: Account, signal: AbortSignal) {
  if (privateCloudConfigured()) return cloudOperation(input, account, "repair", signal);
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
