import { MAX_BRIEF_FIELD_LENGTH, type ProblemAnalysis, type ProblemBrief } from "@/schemas/problem-brief.schema";
import type { RepairResult } from "@/schemas/repair-result.schema";
import { affectedItemQuestion, isUnknownDetail, repairGoalQuestion, repairLocationQuestion, symptomsQuestion } from "./clarification";
import type { ProblemAnalysisInput } from "./inputs";
import { electricalWords, hazardAssessment, problemSafetyText, socketWords } from "./safety";

const tapWords = /\b(?:tap|faucet)\b|水龙头/i;
const doorWords = /\b(?:doors?|hinges?)\b|门/iu;
const doorAlignment = /\b(?:rub(?:s|bing)?|scrap(?:e|es|ing)|sticking|sticks|misalign(?:ed|ment)|sagging|(?:will not|does not|won't|doesn't|cannot|can't) close)\b/iu;
const uncertainDoor = /\b(?:not|no|never) (?:rubbing|scraping|sticking|sagging)\b|\b(?:not sure|doors|sliding|bifold|fire rated|fire door|main door|glass|cabinet|tap|faucet|door handle|door lock|door closer|crack(?:ed)?|broken|swollen|rotten|replace|replacement)\b|换掉|更换|想换/iu;
const inspectionGoal = /\b(?:inspect|check|assess)\b|检查|查看|先看/iu;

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

  if (socketWords.test(text)) return "Power socket";
  if (/\bdown[ -]?lights?\b|筒灯/.test(text)) return "Downlight";
  if (tapWords.test(text)) return "Tap";
  if (/\b(?:sinks?|basins?)\b|水槽/.test(text)) return "Sink / drainage";
  if (/\b(?:pipes?|plumbing)\b|水管/.test(text)) return "Pipe";
  if (/\b(?:cabinet|cupboard)\b|柜/.test(text)) return "Cabinet";
  if (doorWords.test(text)) return "Door";
  if (/\b(?:aircon|air conditioner)\b|空调/.test(text)) return "Air conditioner";
  if (/\b(?:lights?|lamps?)\b|灯/.test(text)) return "Light fitting";
  if (/\b(?:switch|switches)\b|开关/.test(text)) return "Light switch";
  if (electricalWords.test(text)) return "Electrical fixture";
  if (/\bceiling\b|天花/.test(text)) return "Ceiling";
  if (/\bwalls?\b|墙/.test(text)) return "Wall";
  if (/\btiles?\b|瓷砖/.test(text)) return "Floor tile";
  if (/\bfloor(?:ing|s)?\b|地板/.test(text)) return "Flooring";
  if (/leak|water|漏水/.test(text)) return "Plumbing fixture";
  if (category?.includes("electrical")) return "Electrical fixture";
  if (category?.includes("water")) return "Plumbing fixture";
  if (category?.includes("door") || category?.includes("cabinet")) return "Door / cabinet";
  if (category?.includes("wall") || category?.includes("ceiling")) return "Wall / ceiling";
  if (category?.includes("tile") || category?.includes("floor")) return "Tiles / floor";
  return "Unknown item";
}

const intent = /\b(?:please|(?:want|would like|need|hope|prefer) to|can (?:you|someone)|could (?:you|someone)|looking to|plan to)\s+(?:(?:get|have)\s+\w+\s+)?(?:inspect|check|assess|replace|repair|fix|adjust)\b|(?:想|希望|需要|打算|请人)(?:先)?(?:检查|查看|更换|换掉|换|维修|修理|修|调整)/iu;

function inferGoal(text: string, directAnswer = false) {
  const choice = text.match(intent) ?? text.match(/\bneeds? (?:a |an )?(?:(?:small|minor|hinge|alignment|door) )*adjustment\b/iu);
  if (directAnswer && (choice || /^\s*(?:inspect|check|assess|replace|repair|fix|adjust)\b|^\s*(?:检查|查看|更换|换掉|换|维修|修理|修|调整)/iu.test(text))) {
    return text.trim().slice(0, MAX_BRIEF_FIELD_LENGTH);
  }
  if (choice?.index !== undefined) {
    return text.slice(choice.index).split(/[.!?。！？\n]/u)[0].trim().slice(0, MAX_BRIEF_FIELD_LENGTH);
  }
}

export function demoAnalysis(input: ProblemAnalysisInput): ProblemAnalysis {
  const description = input.description.trim();
  const answers = input.clarification_history ?? [];
  const clarification = answers.map(({ answer }) => answer).join("\n");
  const text = `${description}\n${clarification}`.toLowerCase();
  const existingBrief = input.existing_problem_brief;
  const hazard = hazardAssessment(text);
  const answerTo = (question: string) => {
    const answer = answers.find((entry) => entry.question === question)?.answer.trim();
    return answer && !isUnknownDetail(answer) ? answer : undefined;
  };

  let item = inferItem(text, input.category_hint?.toLowerCase(), Boolean(hazard));
  if (item === "Unknown item" && existingBrief?.affected_item && existingBrief.affected_item !== "Unknown") {
    item = existingBrief.affected_item;
  }
  if (!hazard) item = answerTo(affectedItemQuestion) ?? item;

  const locationMatch = text.match(locationWords)?.[1];
  let location = locationMatch
    ? locations[locationMatch] || locationMatch.replace(/^./, (character) => character.toUpperCase())
    : "Unknown";
  if (location === "Unknown" && existingBrief?.location && existingBrief.location !== "Unknown") {
    location = existingBrief.location;
  }
  if (location === "Unknown") location = answerTo(repairLocationQuestion) ?? location;

  const clarifiedGoal = answers.map(({ question, answer }) => inferGoal(answer, question === repairGoalQuestion)).find(Boolean);
  const goal = clarifiedGoal ?? inferGoal(description) ?? existingBrief?.customer_goal;
  const customerGoal = hazard ? "Arrange an urgent safety assessment" : goal && !isUnknownDetail(goal) ? goal : "Unknown";

  const missingQuestions: string[] = [];
  if (!hazard) {
    if (item === "Unknown item") missingQuestions.push(affectedItemQuestion);
    if (location === "Unknown") missingQuestions.push(repairLocationQuestion);
    if (description.length < 12) missingQuestions.push(symptomsQuestion);
  }
  const note = clarification || existingBrief?.condition || "Based on homeowner description";
  const condition = hazard ? `${hazard.likely_issue}. ${note}` : note;
  const existingDetails = Object.entries(existingBrief?.dynamic_details ?? {})
    .filter(([key]) => key !== "selected_issue_type" && key !== "issue_type_source")
    .slice(0, 18);

  return {
    problem_brief: {
      request_id: input.request_id,
      property_id: input.property.id,
      property: input.property.home_type,
      location,
      affected_item: item,
      observed_problem: answerTo(symptomsQuestion) || description || existingBrief?.observed_problem || "Unknown",
      condition: condition.slice(0, MAX_BRIEF_FIELD_LENGTH),
      customer_goal: customerGoal,
      dynamic_details: {
        ...Object.fromEntries(existingDetails),
        selected_issue_type: input.category_hint || null,
        issue_type_source: input.category_hint ? "user_selected" : "rule_inferred",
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

  if (doorWords.test(brief.affected_item) && !electricalWords.test(text)
    && !isUnknownDetail(goal) && !inspectionGoal.test(goal) && !uncertainDoor.test(`${text} ${goal}`)) {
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
    && !isUnknownDetail(goal) && !inspectionGoal.test(goal)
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
