import type { PriceResult } from "@/schemas/price-result.schema";
import type { ProjectBrief } from "@/schemas/project-brief.schema";

export function analysisSourceLabel(source: ProjectBrief["source"]) {
  if (source === "demo") return "Demo assessment";
  if (source === "live") return "Live AI assessment";
  return "Assessment source unavailable";
}

export function priceDisplay(pricing: PriceResult, source: ProjectBrief["source"]) {
  const verified = pricing.source_status === "verified";
  const displayable = verified || (source === "demo" && pricing.source_status === "demo_only");
  const { estimated_min_price: min, estimated_max_price: max } = pricing;
  if (pricing.available && displayable && min != null && max != null) {
    return {
      label: source === "demo" ? "Demo price range" : "Indicative price range",
      range: `S$${min.toLocaleString("en-SG")} – S$${max.toLocaleString("en-SG")}`,
      reason: undefined,
    };
  }
  return {
    label: "Price range",
    range: "Unavailable",
    reason: pricing.unavailable_reason || (pricing.available
      ? "The source of this saved estimate could not be verified."
      : "A reliable estimate is unavailable for this repair."),
  };
}
