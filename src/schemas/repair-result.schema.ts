import { z } from "zod";

export const RepairResultSchema = z.object({
  likely_issue: z.string().max(2_000),
  urgency: z.enum(["Low", "Medium", "High"]),
  recommended_work: z.string().max(8_000),
  estimated_duration: z.string().max(500),
  site_visit_required: z.boolean(),
  confidence: z.enum(["Low", "Medium", "High"]),
});

export type RepairResult = z.infer<typeof RepairResultSchema>;
