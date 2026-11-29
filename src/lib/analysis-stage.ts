type AnalysisState = {
  analysis_stage?: "extract" | "clarify" | "review" | "final" | "complete";
  status: "draft" | "collecting_info" | "review" | "analysing" | "ready";
  analysis?: { missing_questions: string[] };
  project?: unknown;
};

export type AnalysisStage = NonNullable<AnalysisState["analysis_stage"]>;

export function persistedAnalysisStage(request: AnalysisState): AnalysisStage {
  if (request.project) return "complete";
  if (request.analysis_stage) return request.analysis_stage;
  if (!request.analysis) return "extract";
  if (request.status === "collecting_info" && request.analysis.missing_questions.length) return "clarify";
  return "review";
}
