import type { ProblemBrief } from "@/schemas/problem-brief.schema";
import { matchPrice, type EstimateOptions } from "./matcher";
import { getPriceCatalog } from "./repository";

export function estimatePrice(brief: ProblemBrief, options: EstimateOptions) {
  return matchPrice(brief, getPriceCatalog(), options);
}
