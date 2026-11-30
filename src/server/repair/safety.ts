import type { ProblemBrief } from "@/schemas/problem-brief.schema";
import type { RepairResult } from "@/schemas/repair-result.schema";

export const socketWords = /\b(?:sockets?|outlets?|power points?|plug points?)\b|插座/iu;
export const electricalWords = /\b(?:sockets?|outlets?|power points?|plug points?|switch(?:es)?|electrical|wires?|wiring|circuit breakers?|down[ -]?lights?|ceiling lights?|light fittings?|light fixtures?)\b|插座|电线|电气|开关|触电/iu;

const fireSignals = /\b(?:sparks?|sparking|smoke|smoking|flames?|on fire|fire started|burn(?:t|ing) (?:smell|odou?r)|smells? (?:(?:of|like) )?burn(?:t|ing)|arcing)\b|冒火花|火花|冒烟|起火|火灾|烧焦|焦味|焦糊味/iu;
const gasSignals = /\b(?:gas leak|smell(?:s|ed|ing)? (?:of |like )?gas|gas (?:smell|odou?r)|suspected gas|gas meter (?:is )?hissing)\b|煤气泄漏|燃气泄漏|煤气味|燃气味|煤气漏|燃气漏/iu;
const propertySignals = /\b(?:serious property hazard|burst pipe|major leak|flooding|load[- ]bearing crack|structural crack|crack (?:in|on) (?:a |the )?load[- ]bearing|rapidly widening crack|sagging ceiling|ceiling (?:has )?collapsed|bulging wall|exposed rebar)\b|水管爆裂|水管爆了|结构裂缝|承重墙开裂|天花板坍塌|天花板下垂/iu;

export function hazardAssessment(text: string): RepairResult | undefined {
  if (gasSignals.test(text)) {
    return urgentAssessment("Possible gas leak", "Leave the area. Avoid flames and electrical switches. From a safe location, contact local emergency services or your gas supplier for urgent help.");
  }

  const electricalHazard = /\b(?:electrical hazard|electric(?:al)? shock|exposed (?:live )?wires?|live wires?|electrocut(?:ed|ion))\b|触电|漏电|裸露电线/iu.test(text)
    || (electricalWords.test(text) && /\b(?:water|wet|damp|moisture|flood(?:ed|ing)?|burnt|charred|scorch(?:ed|ing)?|crackl(?:es?|ing)|overheat(?:ed|ing)?|hot to (?:the )?touch)\b|浸水|进水|潮湿|烧焦/iu.test(text));
  if (fireSignals.test(text) || electricalHazard) {
    return urgentAssessment("Possible fire or electrical hazard", "If there is smoke, fire, or immediate danger, leave the area and contact local emergency services. Keep people away from wet or damaged electrical equipment and arrange an urgent inspection by a licensed electrician.");
  }

  if (propertySignals.test(text)) {
    return urgentAssessment("Potential serious property hazard", "Keep clear of the affected area and arrange an urgent professional inspection. Leave the area and contact local emergency services if there is immediate danger.");
  }
}

function urgentAssessment(likely_issue: string, recommended_work: string): RepairResult {
  return {
    likely_issue,
    urgency: "High",
    recommended_work,
    estimated_duration: "To be confirmed after urgent inspection",
    site_visit_required: true,
    confidence: "Low",
  };
}

export function problemSafetyText(brief: ProblemBrief, description = "", additionalEvidence: readonly string[] = []) {
  return [description, brief.affected_item, brief.observed_problem, brief.condition, brief.customer_goal,
    brief.location, ...Object.values(brief.dynamic_details), ...additionalEvidence].join("\n");
}
