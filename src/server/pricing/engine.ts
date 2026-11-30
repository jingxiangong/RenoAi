import "server-only";

import type { ProblemBrief } from "@/schemas/problem-brief.schema";
import catalog from "../../../data/pricing/beta-price-catalog.json";
import { matchPrice, type EstimateOptions } from "./matcher";

export function estimatePrice(brief: ProblemBrief, options: EstimateOptions) {
  return matchPrice(brief, catalog, options);
}
