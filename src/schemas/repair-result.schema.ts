import { z } from "zod";

const MAX_ISSUE_LENGTH = 2_000;
const MAX_RECOMMENDATION_LENGTH = 8_000;
const MAX_DURATION_LENGTH = 500;
const missingAdvice = /^(?:unknown|none|n\/?a|null|not (?:known|available|provided))[.!]?$/i;
const unknownCause = /^(?:unknown|unclear|undetermined|not known|insufficient (?:data|information))[.!]?$/i;
const monetaryAmount = /(?:\p{Sc}|\b(?:SGD|USD|MYR|CNY|RMB)\b)\s*\p{Nd}|\p{Nd}[\p{Nd},.]*\s*(?:SGD|USD|MYR|CNY|RMB|(?:Singapore |US )?dollars?|bucks)\b|[\p{Nd}零一二三四五六七八九十百千万]+\s*(?:新加坡元|新币|美元|人民币|块钱|元(?![件素材]))/iu;

export const RepairResultSchema = z.object({
  likely_issue: z.string().max(MAX_ISSUE_LENGTH),
  urgency: z.enum(["Low", "Medium", "High"]),
  recommended_work: z.string().max(MAX_RECOMMENDATION_LENGTH),
  estimated_duration: z.string().max(MAX_DURATION_LENGTH),
  site_visit_required: z.boolean(),
  confidence: z.enum(["Low", "Medium", "High"]),
});

export type RepairResult = z.infer<typeof RepairResultSchema>;

// Keep historical records readable while holding new provider responses to the live contract.
export const LiveRepairResultSchema = RepairResultSchema.extend({
  likely_issue: z.string().trim().min(1).max(MAX_ISSUE_LENGTH),
  recommended_work: z.string().trim().min(1).max(MAX_RECOMMENDATION_LENGTH)
    .refine((work) => !missingAdvice.test(work), "Repair guidance is missing."),
  estimated_duration: z.string().trim().min(1).max(MAX_DURATION_LENGTH),
}).refine((result) => ![result.likely_issue, result.recommended_work, result.estimated_duration]
  .some((text) => monetaryAmount.test(text)), "Repair assessment cannot contain prices.")
  .transform((result) => {
    const undetermined = unknownCause.test(result.likely_issue);
    const urgency = undetermined && result.urgency === "Low" ? "Medium" : result.urgency;
    const confidence = undetermined ? "Low" : result.confidence;
    return {
      ...result,
      urgency,
      confidence,
      site_visit_required: result.site_visit_required || urgency === "High" || confidence === "Low",
    };
  });
