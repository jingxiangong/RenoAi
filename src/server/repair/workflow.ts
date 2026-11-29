import "server-only";

import { createHash } from "node:crypto";
import { ProblemAnalysisSchema, type ProblemBrief } from "@/schemas/problem-brief.schema";
import type { ProjectBrief } from "@/schemas/project-brief.schema";
import { RepairRequestSchema, type RepairRequest } from "@/schemas/repair-request.schema";
import { RepairResultSchema } from "@/schemas/repair-result.schema";
import { getAccountProperty, getAccountRequest } from "@/server/account-data/repository";
import type { authenticateAccount } from "@/server/account";
import { getAnalysisAvailability, type AnalysisSource } from "@/server/ai/config";
import { loadModelImages } from "@/server/ai/model-images";
import { problemBriefSystemPrompt } from "@/server/ai/prompts/problem-brief";
import { repairAgentSystemPrompt } from "@/server/ai/prompts/repair-agent";
import { requestQwen } from "@/server/ai/qwen";
import { claimRepairOperation, finishRepairOperation, type QwenStage, type QwenUsage } from "@/server/ai/qwen-quota";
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
type UsageRecorder = (usage: QwenUsage) => void;

function briefForProvider({ request_id, property_id, ...problem }: ProblemBrief) {
  void request_id;
  void property_id;
  return problem;
}

async function createProblemAnalysis(
  input: ProblemAnalysisInput,
  source: AnalysisSource,
  stage: "extract" | "clarify",
  images: string[] = [],
  onUsage?: UsageRecorder,
) {
  const analysis = source === "demo" ? demoAnalysis(input) : await requestQwen({
    stage,
    schema: ProblemAnalysisSchema,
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
    onUsage,
  });

  const problem_brief = {
    ...analysis.problem_brief,
    request_id: input.request_id,
    property_id: input.property.id,
    property: input.property.home_type,
  };
  if (stage === "clarify" || analysis.is_complete || !analysis.missing_questions.length) {
    return { problem_brief, is_complete: true, missing_questions: [] };
  }
  return { ...analysis, problem_brief };
}

async function makeProject({
  problem, description, source, evidence, confirmation, onUsage,
}: {
  problem: ProblemBrief;
  description: string;
  source: AnalysisSource;
  evidence: ProjectBrief["evidence"];
  confirmation: ProjectBrief["user_confirmation"];
  onUsage?: UsageRecorder;
}): Promise<ProjectBrief> {
  const hazard = hazardAssessment(problemSafetyText(problem, description));
  const repair = hazard ?? (source === "demo"
    ? demoRepair(problem, description)
    : await requestQwen({
        stage: "repair",
        schema: RepairResultSchema,
        system: repairAgentSystemPrompt,
        input: briefForProvider(problem),
        onUsage,
      }));
  const pricing = await estimatePrice(problem, {
    mode: source, description, recommendedWork: repair.recommended_work,
  });
  return {
    request_id: problem.request_id,
    status: "ready",
    source,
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
) {
  const revision = revisionRequired(input.revision);
  if (input.local) throw new RepairApiError(400, "Use the saved repair to continue.");
  const { ownerId, quotaId } = await account.getCloudIdentity();
  const unavailable = () => new RepairApiError(503, "Saved repair data is temporarily unavailable.");
  const request = await getAccountRequest(ownerId, input.request_id).catch(() => { throw unavailable(); });
  if (!request) throw new RepairApiError(404, "This repair is no longer available.");
  const property = await getAccountProperty(ownerId, request.property_id).catch(() => { throw unavailable(); });
  if (!property) throw new RepairApiError(404, "The home for this repair no longer exists.");

  const answers = "answers" in input ? input.answers : undefined;
  if (request.revision === revision && answers) {
    const questions = request.analysis?.missing_questions ?? [];
    if (answers.length !== questions.length || answers.some((answer, index) => answer.question !== questions[index])) {
      throw new RepairApiError(400, "These answers do not match the current questions.");
    }
  }

  const key = { ownerId, requestId: request.id, revision, stage };
  const availability = getAnalysisAvailability();
  const source = request.analysis_source ?? availability.mode;
  const deterministicHazard = stage === "repair" && request.analysis &&
    hazardAssessment(problemSafetyText(request.analysis.problem_brief, request.description));
  const usesModel = source === "live" && !deterministicHazard;
  const startAllowed = !usesModel || (availability.mode === "live" && availability.available);
  const unavailableMessage = availability.paused
    ? "New model calls are paused."
    : "Live AI is unavailable. Check the server configuration before continuing.";
  const fingerprint = answers ? createHash("sha256").update(JSON.stringify(answers)).digest("hex") : "";

  const outcome = await executeClaimedOperation(
    () => claimRepairOperation(key, { quotaId, source, usesModel, fingerprint, startAllowed, unavailableMessage }),
    async (onUsage) => {
      if (stage === "repair") return finalUpdate(request, source, onUsage);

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
      }, source, stage, images, onUsage);

      return {
        status: analysis.is_complete ? "review" : "collecting_info",
        analysis_stage: analysis.is_complete ? "review" : "clarify",
        brief_version: (request.brief_version ?? 0) + 1,
        analysis_source: source,
        analysis,
        ...(answers ? { clarification_history: answers } : {}),
      };
    },
    (result, usage) => finishRepairOperation(key, result, usage),
  );

  return outcome.state === "complete"
    ? { state: "complete" as const, request: parseSavedRequest(outcome.request) }
    : outcome;
}

async function finalUpdate(request: RepairRequest, source: AnalysisSource, onUsage: UsageRecorder) {
  if (!request.analysis || !request.confirmation || request.confirmation.brief_version !== request.brief_version) {
    throw new RepairApiError(409, "Confirm the current brief before starting final analysis.");
  }
  const project = await makeProject({
    problem: request.analysis.problem_brief,
    description: request.description,
    source,
    evidence: request.evidence,
    confirmation: request.confirmation,
    onUsage,
  });
  return { status: "ready", analysis_stage: "complete", analysis_source: source, project };
}

export async function extractRepair(input: ExtractionInput, account: Account) {
  if (privateCloudConfigured()) return cloudOperation(input, account, "extract");
  localDemoOnly();
  if (!input.local || input.revision) throw new RepairApiError(400, "The repair description is required.");
  const analysis = await createProblemAnalysis({ request_id: input.request_id, ...input.local }, "demo", "extract");
  return { state: "local" as const, analysis };
}

export async function clarifyRepair(input: ClarificationInput, account: Account) {
  if (privateCloudConfigured()) return cloudOperation(input, account, "clarify");
  localDemoOnly();
  if (!input.local || input.revision) throw new RepairApiError(400, "The current repair brief is required.");
  assertSameRequest(input.request_id, input.local.existing_problem_brief);
  const analysis = await createProblemAnalysis({
    request_id: input.request_id,
    ...input.local,
    clarification_history: input.answers,
    clarification: input.answers.map(({ question, answer }) => `${question}: ${answer}`).join("\n"),
  }, "demo", "clarify");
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

export async function analyseRepair(input: FinalAnalysisInput, account: Account) {
  if (privateCloudConfigured()) return cloudOperation(input, account, "repair");
  localDemoOnly();
  if (!input.local || input.revision) throw new RepairApiError(400, "Confirm the current repair brief before continuing.");
  const { problem, confirmation, description } = input.local;
  assertSameRequest(input.request_id, problem);
  checkLocalConfirmation(account.scope, problem, confirmation);
  const project = await makeProject({ problem, description, confirmation, source: "demo", evidence: { photos: [], videos: [] } });
  return { state: "local" as const, project };
}
