import { z } from "zod";

export const MAX_BRIEF_FIELD_LENGTH = 500;
export const MAX_BRIEF_PROBLEM_LENGTH = 2_000;
export const MAX_CLARIFICATION_QUESTION_LENGTH = 500;
export const MAX_CLARIFICATION_QUESTIONS = 4;
const briefField = z.string().max(MAX_BRIEF_FIELD_LENGTH);

export const ProblemBriefSchema = z.object({
  request_id: z.string().min(1).max(128),
  property_id: z.string().min(1).max(128),
  property: z.string().max(100),
  location: briefField,
  affected_item: briefField,
  observed_problem: z.string().max(MAX_BRIEF_PROBLEM_LENGTH),
  duration: briefField.optional(),
  condition: briefField.optional(),
  customer_goal: briefField,
  dynamic_details: z.record(
    z.string().max(80),
    z.union([briefField, z.number(), z.boolean(), z.null()]),
  ).refine((details) => Object.keys(details).length <= 20, "Too many repair details"),
});

export const ProblemAnalysisSchema = z.object({
  problem_brief: ProblemBriefSchema,
  is_complete: z.boolean(),
  missing_questions: z.array(z.string().trim().min(1).max(MAX_CLARIFICATION_QUESTION_LENGTH))
    .max(MAX_CLARIFICATION_QUESTIONS),
});

const liveBriefField = z.string().trim().min(1).max(MAX_BRIEF_FIELD_LENGTH);
export const LiveProblemAnalysisSchema = ProblemAnalysisSchema.extend({
  problem_brief: ProblemBriefSchema.extend({
    location: liveBriefField,
    affected_item: liveBriefField,
    observed_problem: z.string().trim().min(1).max(MAX_BRIEF_PROBLEM_LENGTH),
    customer_goal: liveBriefField,
  }),
}).refine((analysis) => !analysis.is_complete || analysis.missing_questions.length === 0, {
  message: "A complete brief cannot have open questions.",
});

export type ProblemBrief = z.infer<typeof ProblemBriefSchema>;
export type ProblemAnalysis = z.infer<typeof ProblemAnalysisSchema>;
