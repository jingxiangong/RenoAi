import { z } from "zod";
import { MAX_CLARIFICATION_ANSWER_LENGTH, MAX_REPAIR_DESCRIPTION_LENGTH } from "@/lib/repair-limits";
import {
  MAX_CLARIFICATION_QUESTION_LENGTH,
  MAX_CLARIFICATION_QUESTIONS,
  ProblemBriefSchema,
} from "@/schemas/problem-brief.schema";
import { PropertySchema } from "@/schemas/property.schema";

export const RequestIdSchema = z.string().trim().min(1).max(128);
const RevisionSchema = z.number().int().positive().max(2_147_483_647);
const requestInput = {
  request_id: RequestIdSchema,
  revision: RevisionSchema.optional(),
};
const operationInput = { ...requestInput, status_only: z.literal(true).optional() };
const localInput = {
  property: PropertySchema.pick({ id: true, home_type: true }).extend({ id: RequestIdSchema }),
  description: z.string().trim().min(1).max(MAX_REPAIR_DESCRIPTION_LENGTH),
  category_hint: z.string().max(100).optional(),
};

const clarificationAnswer = z.object({
  question: z.string().max(MAX_CLARIFICATION_QUESTION_LENGTH),
  answer: z.string().trim().min(1).max(MAX_CLARIFICATION_ANSWER_LENGTH),
});
export const ClarificationAnswersSchema = z.array(clarificationAnswer).min(1).max(MAX_CLARIFICATION_QUESTIONS);
const localConfirmation = z.object({
  confirmed: z.literal(true),
  confirmed_at: z.iso.datetime(),
  brief_version: RevisionSchema,
  proof: z.string().regex(/^[a-f0-9]{64}$/),
});

export const ExtractionInputSchema = z.strictObject({
  ...operationInput,
  local: z.object(localInput).optional(),
});

export const ClarificationInputSchema = z.strictObject({
  ...operationInput,
  answers: ClarificationAnswersSchema,
  local: z.object({ ...localInput, existing_problem_brief: ProblemBriefSchema }).optional(),
});

export const ConfirmationInputSchema = z.strictObject({
  ...requestInput,
  local: z.object({ problem: ProblemBriefSchema, brief_version: RevisionSchema }).optional(),
});

export const FinalAnalysisInputSchema = z.strictObject({
  ...operationInput,
  local: z.object({
    problem: ProblemBriefSchema,
    description: z.string().trim().min(1).max(MAX_REPAIR_DESCRIPTION_LENGTH),
    confirmation: localConfirmation,
    clarification_answers: z.array(clarificationAnswer.shape.answer).max(MAX_CLARIFICATION_QUESTIONS).optional(),
  }).optional(),
});

export type ExtractionInput = z.infer<typeof ExtractionInputSchema>;
export type ClarificationInput = z.infer<typeof ClarificationInputSchema>;
export type ConfirmationInput = z.infer<typeof ConfirmationInputSchema>;
export type FinalAnalysisInput = z.infer<typeof FinalAnalysisInputSchema>;
export type ProblemAnalysisInput = {
  request_id: string;
  property: z.infer<typeof localInput.property>;
  description: string;
  category_hint?: string;
  existing_problem_brief?: z.infer<typeof ProblemBriefSchema>;
  clarification_history?: z.infer<typeof ClarificationAnswersSchema>;
  clarification?: string;
};
