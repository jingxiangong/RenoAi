import "server-only";

import { LiveProblemAnalysisSchema, type ProblemBrief } from "@/schemas/problem-brief.schema";
import type { ProjectBrief } from "@/schemas/project-brief.schema";
import { LiveRepairResultSchema } from "@/schemas/repair-result.schema";
import { problemBriefSystemPrompt } from "@/server/ai/prompts/problem-brief";
import { repairAgentSystemPrompt } from "@/server/ai/prompts/repair-agent";
import { requestQwen, type QwenCallbacks } from "@/server/ai/qwen";
import { estimatePrice } from "@/server/pricing/engine";
import { resolveClarification } from "./clarification";
import { demoAnalysis, demoRepair } from "./demo";
import type { ProblemAnalysisInput } from "./inputs";
import { hazardAssessment, problemSafetyText } from "./safety";

export type AnalysisMode = { source: "demo" } | { source: "live"; callbacks: QwenCallbacks };
export const demoMode: AnalysisMode = { source: "demo" };

function briefForProvider({ request_id, property_id, ...problem }: ProblemBrief) {
  void request_id;
  void property_id;
  return problem;
}

export async function createProblemAnalysis(
  input: ProblemAnalysisInput,
  mode: AnalysisMode,
  stage: "extract" | "clarify",
  prepareImages?: () => Promise<string[]>,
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
    prepareImages,
    callbacks: mode.callbacks,
  });

  const problem_brief = {
    ...analysis.problem_brief,
    request_id: input.request_id,
    property_id: input.property.id,
    property: input.property.home_type,
  };
  const urgent = Boolean(hazardAssessment(problemSafetyText(problem_brief, input.description)));
  return resolveClarification({ ...analysis, problem_brief }, { source: mode.source, isLastRound: stage === "clarify", urgent });
}

export async function makeProject({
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
  const pricing = estimatePrice(problem, {
    mode: source, description, clarificationAnswers, recommendedWork: repair.recommended_work, assessmentUrgency: repair.urgency,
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
