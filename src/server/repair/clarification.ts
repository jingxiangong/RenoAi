import { MAX_CLARIFICATION_QUESTIONS, type ProblemAnalysis } from "@/schemas/problem-brief.schema";

export const repairGoalQuestion = "Do you want to repair it, replace it, or have someone inspect it first?";
export const affectedItemQuestion = "Which item or fixture is affected?";
export const repairLocationQuestion = "Where in the home is the issue located?";
export const symptomsQuestion = "What happened, and what is the item doing now?";

export function isUnknownDetail(value: string) {
  return /^(?:unknown(?: item)?|unsure|not (?:known|sure|specified|decided|provided)|n\/?a|不清楚|不知道|未说明|未决定|未知)?[.!。]?$/iu.test(value.trim());
}

function liveFallbackQuestions({ problem_brief: brief, is_complete }: ProblemAnalysis) {
  if (isUnknownDetail(brief.affected_item)) return [affectedItemQuestion];
  if (isUnknownDetail(brief.observed_problem)) return [symptomsQuestion];
  if (isUnknownDetail(brief.customer_goal)) return [repairGoalQuestion];
  if (isUnknownDetail(brief.location)) return [repairLocationQuestion];
  return is_complete ? [] : ["What else should we know before deciding what work is needed?"];
}

export function resolveClarification(analysis: ProblemAnalysis, { source, isLastRound, urgent }: {
  source: "demo" | "live";
  isLastRound: boolean;
  urgent: boolean;
}): ProblemAnalysis {
  if (isLastRound || urgent) return { ...analysis, is_complete: true, missing_questions: [] };

  const questions = [...new Set(analysis.missing_questions)];
  const { affected_item, customer_goal } = analysis.problem_brief;
  if (source === "live" && questions.length === 0) questions.push(...liveFallbackQuestions(analysis));
  if (source === "demo" && questions.length < MAX_CLARIFICATION_QUESTIONS
    && !isUnknownDetail(affected_item) && isUnknownDetail(customer_goal)) questions.push(repairGoalQuestion);

  return { ...analysis, is_complete: questions.length === 0, missing_questions: questions };
}
