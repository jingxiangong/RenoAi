import { MAX_BRIEF_FIELD_LENGTH, type ProblemAnalysis, type ProblemBrief } from "@/schemas/problem-brief.schema";
import type { RepairResult } from "@/schemas/repair-result.schema";
import type { ProblemAnalysisInput } from "./inputs";

const tapWords = /\b(?:tap|faucet)\b|水龙头/i;
const socketWords = /\b(?:sockets?|outlets?|power points?|plug points?)\b|插座/iu;
const electricalWords = /\b(?:sockets?|outlets?|power points?|plug points?|switch(?:es)?|electrical|wires?|wiring|circuit breakers?|down[ -]?lights?|ceiling lights?|light fittings?|light fixtures?)\b|插座|电线|电气|触电/iu;
const doorWords = /\b(?:doors?|hinges?)\b|门/iu;
const doorAlignment = /\b(?:rub(?:s|bing)?|scrap(?:e|es|ing)|sticking|sticks|misalign(?:ed|ment)|sagging|(?:will not|does not|won't|doesn't|cannot|can't) close)\b/iu;
const uncertainDoor = /\b(?:not|no|never) (?:rubbing|scraping|sticking|sagging)\b|\b(?:not sure|doors|sliding|bifold|fire rated|fire door|main door|glass|cabinet|tap|faucet|door handle|door lock|door closer|crack(?:ed)?|broken|swollen|rotten|replace|replacement)\b/iu;
const symptomsOfFire = /\b(?:sparks?|sparking|smoke|smoking|flames?|on fire|fire started|burn(?:t|ing) (?:smell|odou?r)|smells? (?:(?:of|like) )?burn(?:t|ing)|arcing)\b|冒火花|火花|冒烟|起火|烧焦|焦味/iu;

export function hazardAssessment(text: string): RepairResult | undefined {
  const fire = symptomsOfFire.test(text);
  const electricalHazard = /\b(?:electrical hazard|electric(?:al)? shock|exposed (?:live )?wires?|live wires?|electrocut(?:ed|ion))\b|触电|裸露电线/iu.test(text)
    || (electricalWords.test(text) && /\b(?:water|wet|damp|moisture|flood(?:ed|ing)?|burnt|charred|scorch(?:ed|ing)?|crackl(?:es?|ing)|overheat(?:ed|ing)?|hot to (?:the )?touch)\b|浸水|进水|潮湿|烧焦/iu.test(text));
  if (fire || electricalHazard) {
    return {
      likely_issue: "Possible fire or electrical hazard",
      urgency: "High",
      recommended_work: "Keep clear of the affected area and stop using the equipment. If there is smoke, fire, or immediate danger, leave the area and contact local emergency services. Keep people away from wet or damaged electrical equipment and arrange an urgent inspection by a licensed electrician.",
      estimated_duration: "To be confirmed after urgent inspection",
      site_visit_required: true,
      confidence: "Low",
    };
  }
  if (/\b(?:serious property hazard|gas leak|smell(?:s)? (?:of |like )?gas|gas smell|suspected gas|burst pipe|major leak|flooding|load[- ]bearing crack|structural crack|crack (?:in|on) (?:a |the )?load[- ]bearing|rapidly widening crack|sagging ceiling|ceiling (?:has )?collapsed|bulging wall|exposed rebar)\b|煤气泄漏|燃气泄漏|水管爆裂|结构裂缝|天花板坍塌/iu.test(text)) {
    return {
      likely_issue: "Potential serious property hazard",
      urgency: "High",
      recommended_work: "Keep clear of the affected area and arrange an urgent professional inspection. Leave the area and contact local emergency services if there is an immediate danger.",
      estimated_duration: "To be confirmed after urgent inspection",
      site_visit_required: true,
      confidence: "Low",
    };
  }
}

export function problemSafetyText(brief: ProblemBrief, description = "", additionalEvidence: readonly string[] = []) {
  return [description, brief.affected_item, brief.observed_problem, brief.condition, brief.customer_goal,
    brief.location, ...Object.values(brief.dynamic_details), ...additionalEvidence].join(" ");
}
const locationWords = /(bedroom|bathroom|kitchen|living room|balcony|卧室|厕所|浴室|厨房|客厅)/;
const locations: Record<string, string> = {
  卧室: "Bedroom",
  厕所: "Bathroom",
  浴室: "Bathroom",
  厨房: "Kitchen",
  客厅: "Living room",
};

function inferItem(text: string, category: string | undefined, hazardous: boolean) {
  if (hazardous && electricalWords.test(text)) {
    if (socketWords.test(text)) return "Power socket";
    return "Electrical fixture";
  }
  if (category?.includes("water")) {
    if (tapWords.test(text)) return "Tap";
    if (/sink|basin|水槽/.test(text)) return "Sink / drainage";
    if (/pipe|水管/.test(text)) return "Pipe";
    return "Plumbing fixture";
  }

  if (category?.includes("electrical")) {
    if (/\bdown[ -]?light\b|筒灯/.test(text)) return "Downlight";
    if (/light|lamp|灯/.test(text)) return "Light fitting";
    if (/switch|开关/.test(text)) return "Light switch";
    if (socketWords.test(text)) return "Power socket";
    return "Electrical fixture";
  }

  if (category?.includes("door") || category?.includes("cabinet")) {
    return /cabinet|cupboard|柜/.test(text) ? "Cabinet" : "Door";
  }

  if (category?.includes("wall") || category?.includes("ceiling")) {
    return /ceiling|天花/.test(text) ? "Ceiling" : "Wall";
  }

  if (category?.includes("tile") || category?.includes("floor")) {
    return /tile|瓷砖/.test(text) ? "Floor tile" : "Flooring";
  }

  if (/\bdown[ -]?light\b|筒灯/.test(text)) return "Downlight";
  if (doorWords.test(text)) return "Door";
  if (/leak|water|pipe|tap|漏水|水管|水龙头/.test(text)) {
    return tapWords.test(text) ? "Tap" : "Pipe";
  }
  if (socketWords.test(text) || /power|switch|electric|电/.test(text)) return "Power socket";
  if (/wall|ceiling|crack|paint|墙|天花/.test(text)) return "Wall / ceiling";
  if (/tile|floor|瓷砖|地板/.test(text)) return "Tiles / floor";
  if (/aircon|air conditioner|空调/.test(text)) return "Air conditioner";
  return "Unknown item";
}

export function demoAnalysis(input: ProblemAnalysisInput): ProblemAnalysis {
  const description = input.description.trim();
  const clarification = input.clarification?.trim();
  const text = `${input.description} ${input.clarification || ""}`.toLowerCase();
  const existingBrief = input.existing_problem_brief;
  const hazard = hazardAssessment(text);

  let item = inferItem(text, input.category_hint?.toLowerCase(), Boolean(hazard));
  if (item === "Unknown item" && existingBrief?.affected_item && existingBrief.affected_item !== "Unknown") {
    item = existingBrief.affected_item;
  }

  const locationMatch = text.match(locationWords)?.[1];
  let location = locationMatch
    ? locations[locationMatch] || locationMatch.replace(/^./, (character) => character.toUpperCase())
    : "Unknown";
  if (location === "Unknown" && existingBrief?.location && existingBrief.location !== "Unknown") {
    location = existingBrief.location;
  }

  const missingQuestions: string[] = [];
  if (!hazard) {
    if (item === "Unknown item") missingQuestions.push("Which item or fixture is affected?");
    if (location === "Unknown") missingQuestions.push("Where in the home is the issue located?");
    if (description.length < 12) missingQuestions.push("What happened, and what is the item doing now?");
  }
  const note = clarification || existingBrief?.condition || "Based on homeowner description";
  const condition = hazard ? `${hazard.likely_issue}. ${note}` : note;
  const safeGoal = `Restore the ${item.toLowerCase()} to safe, normal working condition`;

  return {
    problem_brief: {
      request_id: input.request_id,
      property_id: input.property.id,
      property: input.property.home_type,
      location,
      affected_item: item,
      observed_problem: description || existingBrief?.observed_problem || "Unknown",
      condition: condition.slice(0, MAX_BRIEF_FIELD_LENGTH),
      customer_goal: existingBrief?.customer_goal && existingBrief.customer_goal !== "Unknown"
        ? existingBrief.customer_goal
        : hazard ? "Arrange an urgent safety assessment" : safeGoal.slice(0, MAX_BRIEF_FIELD_LENGTH),
      dynamic_details: {
        ...(existingBrief?.dynamic_details || {}),
        selected_issue_type: input.category_hint || null,
        issue_type_source: input.category_hint ? "user_selected" : "ai_inferred",
      },
    },
    is_complete: missingQuestions.length === 0,
    missing_questions: missingQuestions,
  };
}

export function demoRepair(brief: ProblemBrief, description?: string): RepairResult {
  const text = problemSafetyText(brief, description).toLowerCase();
  const hazard = hazardAssessment(text);
  if (hazard) return hazard;

  const goal = brief.customer_goal.toLowerCase();
  if (electricalWords.test(brief.affected_item) && !doorWords.test(brief.affected_item)) {
    const downlight = /\bdown[ -]?light\b/.test(text) && /\breplace\b/.test(goal) && !/\b(?:not|never) replace\b/.test(goal);
    return {
      likely_issue: "Electrical fixture requires inspection",
      urgency: "Medium",
      recommended_work: downlight
        ? "Have a licensed electrician check the existing point. If the fitting is the fault and the point is sound, replace the downlight at that point."
        : "Stop using the affected fitting and have a licensed electrician inspect it and identify the cause before work is agreed.",
      estimated_duration: "To be confirmed after inspection",
      site_visit_required: true,
      confidence: "Low",
    };
  }

  if (doorWords.test(brief.affected_item) && !electricalWords.test(text) && !uncertainDoor.test(`${text} ${goal}`)) {
    const looseHinge = /\b(?:loose door hinge|door hinge (?:is )?loose|hinge is loose|hinge needs tightening)\b/.test(text);
    if (doorAlignment.test(text) || looseHinge) {
      return {
        likely_issue: looseHinge ? "Possible loose door hinge" : "Possible door alignment issue",
        urgency: "Low",
        recommended_work: looseHinge
          ? "Inspect the existing hinge and tighten the hinge if it is intact and loose."
          : "Inspect the existing hinges and adjust the door alignment if the door and frame are sound.",
        estimated_duration: "To be confirmed after inspection",
        site_visit_required: true,
        confidence: "Low",
      };
    }
  }

  if (tapWords.test(brief.affected_item) && /\b(?:leak(?:s|ing)?|drip(?:s|ping)?)\b/.test(text)
    && !/\b(?:hidden|concealed|behind (?:the )?wall|pipe|socket|door|not (?:leaking|dripping))\b/.test(text)) {
    const replace = /\breplace\b/.test(goal) && !/\b(?:not|never) replace\b/.test(goal);
    return {
      likely_issue: "Tap leak requires inspection",
      urgency: "Medium",
      recommended_work: replace
        ? "Check the existing connection and replace the tap at that connection if it is suitable."
        : "Inspect the accessible fitting, then repair the tap leak if it originates at the tap.",
      estimated_duration: "To be confirmed after inspection",
      site_visit_required: true,
      confidence: "Low",
    };
  }

  return {
    likely_issue: "Cause requires on-site inspection",
    urgency: "Medium",
    recommended_work: "Have a qualified professional inspect the affected area and confirm the cause and work needed.",
    estimated_duration: "To be confirmed after inspection",
    site_visit_required: true,
    confidence: "Low",
  };
}
