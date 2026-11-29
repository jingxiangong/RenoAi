import { z } from "zod";

export const PriceResultSchema = z.object({
  estimated_min_price: z.number().nonnegative().nullable(),
  estimated_max_price: z.number().nonnegative().nullable(),
  currency: z.literal("SGD"),
  available: z.boolean(),
  job_code: z.string().max(100).optional(),
  trade: z.string().max(100).optional(),
  subtype: z.string().max(120).optional(),
  work_goal: z.enum(["adjust", "repair", "replace", "service"]).optional(),
  pricing_unit: z.string().max(80).optional(),
  scope: z.string().max(500).optional(),
  catalog_version: z.string().max(100).optional(),
  source_status: z.enum(["verified", "demo_only", "unavailable"]).optional(),
  source_urls: z.array(z.url({ protocol: /^https$/ })).min(1).max(5).optional(),
  source_checked_on: z.iso.date().optional(),
  unavailable_reason: z.string().max(500).optional(),
}).superRefine((price, ctx) => {
  const min = price.estimated_min_price;
  const max = price.estimated_max_price;
  const valid = price.available
    ? min !== null && max !== null && min <= max
    : min === null && max === null;
  if (!valid) ctx.addIssue({ code: "custom", message: "Invalid estimate range." });

  if (!price.source_status) return; // Older estimates predate provenance.
  if (price.source_status === "unavailable") {
    if (price.available || !price.unavailable_reason) {
      ctx.addIssue({ code: "custom", message: "An unavailable estimate needs a reason." });
    }
    return;
  }
  if (!price.available || !price.job_code || !price.subtype || !price.trade || !price.work_goal
    || !price.pricing_unit || !price.catalog_version || !price.scope) {
    ctx.addIssue({ code: "custom", message: "The price scope and catalog version are required." });
  }
  if (price.source_status === "verified" && (!price.source_urls?.length || !price.source_checked_on)) {
    ctx.addIssue({ code: "custom", message: "Verified estimates need published sources and a check date." });
  }
});

export type PriceResult = z.infer<typeof PriceResultSchema>;
