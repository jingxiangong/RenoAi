import type { PriceResult } from "@/schemas/price-result.schema";
import type { ProblemBrief } from "@/schemas/problem-brief.schema";
import type { RepairResult } from "@/schemas/repair-result.schema";

type WorkGoal = NonNullable<PriceResult["work_goal"]>;
type CatalogRow = {
  job_code: string;
  trade: string;
  subtype: string;
  work_goal: string;
  pricing_unit: string;
  scope: string;
  items: string[];
  symptoms: string[];
  required_context?: string[][];
  exclusions: string[];
  recommendation_terms: string[];
  demo_range: number[];
  live?: {
    range: number[];
    scope: string;
    property_types: string[];
    required_context: string[][];
    source_urls: string[];
    checked_on: string;
  };
};

export type PriceCatalog = { version: string; rows: CatalogRow[] };
export type EstimateOptions = {
  mode: "demo" | "live";
  recommendedWork: string;
  description?: string;
  assessmentUrgency?: RepairResult["urgency"];
};

const failurePhrases = /\b(?:(?:will not|does not|cannot|won t|doesn t|can t) close|no longer closes?|(?:is )?not working|(?:is )?not cooling|not cold|no longer working)\b/g;
const unresolvedNegation = /\b(?:not|no|never|cannot|without|none)\b/;

const multipleCount = "(?:0|[2-9]|[1-9][0-9]+)";
const quantityWords = `(?:${multipleCount}|two|three|four|five|six|seven|eight|nine|ten|both|several|multiple|many|all|various)`;
const units = "(?:items?|doors?|hinges?|pipes?|taps?|faucets?|fixtures?|lights?|downlights?|aircons?|air conditioners?|ac units?|indoor units?|units?|leaks?|points?)";
const quantityModifiers = "(?:(?:existing|standard|recessed|indoor|ceiling|bedroom|identical|faulty|broken) ){0,2}";
const multipleUnits = new RegExp(`\\b(?:${quantityWords} (?:x |of the )?|${multipleCount} ?x ?)${quantityModifiers}${units}\\b`);
const quantityKey = new RegExp(`^(?:qty|quantity|count|(?:affected )?${units} (?:count|quantity)|(?:number|count) of (?:affected )?${units})$`);
const singleUnitValue = new RegExp(`^(?:1|one|single)(?: ${units})?$`);
const pluralUnits = /\b(?:doors|taps|faucets|downlights|light fixtures|ceiling lights|aircons|air conditioners|ac units|indoor units|water pipes|pipe leaks)\b/;
const unrelatedWork = /\b(?:also need|as well as|additional job|separate job|downlight and (?:the )?ceiling light|ceiling light and (?:the )?downlight|install (?:an? )?(?:additional|new) (?:door frame|frame|light point|circuit)|rebuild (?:the )?(?:door )?frame|drill (?:new )?holes? in (?:the )?frame)\b/;
const unclearQuantity = /\b(?:unknown quantity|quantity unknown|not sure how many|several places|various rooms|different rooms)\b/;
const resolvedIssue = /\b(?:works? (?:fine|normally) now|(?:now|currently) work(?:s|ing)? (?:fine|normally)|already (?:fixed|resolved)|(?:problem|issue) (?:has been|is) resolved)\b/;
const unsafeScope = /\b(?:sparks?|sparking|smoke|smoking|burning smell|burnt|electric shock|live wires?|exposed wires?|gas leak|flooding|burst pipe|load bearing|structural|bulging wall|sagging ceiling|widening cracks?|spalling|exposed rebar)\b|冒火花|冒烟|起火|触电|煤气泄漏|结构裂缝/;
const inaccessibleScope = /\b(?:concealed|hidden|(?:in|inside|within|behind) (?:a |the )?walls?|behind (?:the )?tiles|under (?:the )?floor|in slab|underground)\b/;
const taskGroups = [
  /\b(?:door|hinge|doorway|door handle|door lock)\b/,
  /\b(?:water pipe|pipe|plumbing)\b/,
  /\b(?:tap|faucet)\b/,
  /\b(?:downlight|light fitting|ceiling light|ceiling fixture|light switch|bulb)\b/,
  /\b(?:aircon|air conditioner|air conditioning|fan coil|ac unit)\b/,
  /\b(?:socket|outlet|power point|circuit breaker)\b/,
  /\b(?:window|cabinet|cupboard|drawer|toilet|sink|drain|floor trap|shower|ceiling fan|wall fan|wall crack|roof|floor tiles?)\b/,
];
const goalWords: Record<WorkGoal, RegExp> = {
  adjust: /\b(?:adjust(?:ing|ment)?|re ?align(?:ing|ment)?|align(?:ing|ment)?|tighten(?:ing)?)\b/,
  repair: /\b(?:repair(?:ing)?|fix(?:ing)?|reseal(?:ing)?)\b/,
  replace: /\b(?:replace(?:ment)?|replacing|swap(?:ping)?|change (?:the |one |a )?(?:downlight|tap|faucet|hinge|fixture)|new (?:hinge|tap|faucet|door|fixture|downlight))\b/,
  service: /\b(?:service|servicing|routine maintenance|clean(?:ing)?)\b/,
};

function normalize(text: string | undefined) {
  return (text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\bwon't\b/g, "will not")
    .replace(/\bcan't\b/g, "cannot")
    .replace(/n't\b/g, " not")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\bdown light\b/g, "downlight")
    .replace(/\bair con\b/g, "aircon")
    .replace(/\b(?:rub(?:s|bing)?|scrap(?:e|es|ing))(?: (?:against|on|along))? (?:the )?floor\b/g, "rubbing floor")
    .trim();
}

function contains(text: string, phrase: string) {
  return ` ${text} `.includes(` ${phrase} `);
}

function includesAny(text: string, phrases: string[]) {
  return phrases.some((phrase) => contains(text, normalize(phrase)));
}

function hasContext(context: string, requirements: string[][] = []) {
  return requirements.every((alternatives) => includesAny(context, alternatives));
}

function goalsIn(text: string) {
  return (Object.keys(goalWords) as WorkGoal[]).filter((goal) => goalWords[goal].test(text));
}

function unavailable(version: string, reason: string, row?: CatalogRow): PriceResult {
  return {
    ...priceDetails(row),
    estimated_min_price: null,
    estimated_max_price: null,
    currency: "SGD",
    available: false,
    catalog_version: version,
    source_status: "unavailable",
    unavailable_reason: reason,
  };
}

function priceDetails(row?: CatalogRow) {
  if (!row) return {};
  return {
    job_code: row.job_code,
    trade: row.trade,
    subtype: row.subtype,
    work_goal: row.work_goal as WorkGoal,
    pricing_unit: row.pricing_unit,
    scope: row.scope,
  };
}

export function matchPrice(brief: ProblemBrief, catalog: PriceCatalog, options: EstimateOptions): PriceResult {
  const { version, rows } = catalog;
  const item = normalize(brief.affected_item);
  const symptom = normalize(brief.observed_problem);
  const condition = normalize(brief.condition);
  const goal = normalize(brief.customer_goal);
  const original = normalize(options.description);
  const briefDetails = Object.entries(brief.dynamic_details);
  const details = briefDetails
    .filter(([key, value]) => typeof value === "string" && key !== "selected_issue_type" && key !== "issue_type_source")
    .map(([, value]) => normalize(String(value)));
  const context = [item, symptom, condition, goal, normalize(brief.location), original, ...details].filter(Boolean).join(" ");
  const evidence = [symptom, condition, original, ...details];
  if (options.assessmentUrgency === "High" || unsafeScope.test(context)) {
    return unavailable(version, "Potential safety hazard or structural issue requires on-site assessment.");
  }
  if (inaccessibleScope.test(context)) return unavailable(version, "Concealed or inaccessible work requires an inspection.");
  const nonspecificQuantity = briefDetails.some(([key, value]) => quantityKey.test(normalize(key))
    && !singleUnitValue.test(normalize(String(value))));
  if (nonspecificQuantity || multipleUnits.test(context) || pluralUnits.test(context) || unclearQuantity.test(context)) {
    return unavailable(version, "The scope includes several items or does not establish a single pricing unit.");
  }
  if (taskGroups.filter((pattern) => pattern.test(context)).length > 1 || unrelatedWork.test(context)) {
    return unavailable(version, "The request may include multiple jobs.");
  }
  if ([symptom, condition, goal, original, ...details].some((text) => resolvedIssue.test(text)
    || unresolvedNegation.test(text.replace(failurePhrases, "")))) {
    return unavailable(version, "Negative or unclear wording prevents a reliable match.");
  }

  const goals = new Set([...goalsIn(goal), ...goalsIn(original), ...goalsIn(symptom)]);
  // Adjusting a door can satisfy a general request to repair it.
  if (goals.has("adjust") && !goals.has("replace") && !goals.has("service")) goals.delete("repair");
  if (goals.size > 1) return unavailable(version, "Conflicting work goals need to be resolved first.");
  const explicitGoal = [...goals][0];

  const candidates = rows.filter((row) => includesAny(item, row.items)
    && (explicitGoal === undefined || explicitGoal === row.work_goal || (explicitGoal === "repair" && row.work_goal === "adjust"))
    && (row.work_goal !== "replace" || explicitGoal === "replace")
    && evidence.some((text) => includesAny(text, row.symptoms))
    && !includesAny(context, row.exclusions)
    && hasContext(context, row.required_context));
  const [row] = candidates;
  if (candidates.length > 1) return unavailable(version, "More than one catalog job fits the request.");
  if (!row) return unavailable(version, "The catalog has no sufficiently specific match for the item, symptoms, work goal, and quantity.");

  const recommendation = normalize(options.recommendedWork);
  const recommendationGoals = goalsIn(recommendation);
  if (!includesAny(recommendation, row.recommendation_terms)
    || recommendationGoals.some((goal) => goal !== row.work_goal)
    || includesAny(recommendation, row.exclusions)
    || unresolvedNegation.test(recommendation.replace(failurePhrases, ""))
    || unsafeScope.test(recommendation)
    || inaccessibleScope.test(recommendation)
    || unrelatedWork.test(recommendation)
    || multipleUnits.test(recommendation)
    || pluralUnits.test(recommendation)
    || taskGroups.filter((pattern) => pattern.test(recommendation)).length > 1) {
    return unavailable(version, "The recommended work is broader than or differs from the catalog job.", row);
  }

  let range = row.demo_range;
  let sourceUrls: string[] | undefined;
  let sourceCheckedOn: string | undefined;
  let scope = row.scope;
  if (options.mode === "live") {
    if (!row.live) return unavailable(version, "This scope has no verified published price in the Beta catalog.", row);
    if (!row.live.property_types.includes(brief.property) || explicitGoal !== row.work_goal || !hasContext(context, row.live.required_context)) {
      return unavailable(version, "The confirmed scope is outside the conditions of the published price.", row);
    }
    range = row.live.range;
    scope = row.live.scope;
    sourceUrls = row.live.source_urls;
    sourceCheckedOn = row.live.checked_on;
  }
  return {
    ...priceDetails(row),
    scope,
    estimated_min_price: range[0],
    estimated_max_price: range[1],
    currency: "SGD",
    available: true,
    catalog_version: version,
    source_status: options.mode === "demo" ? "demo_only" : "verified",
    ...(sourceUrls ? { source_urls: sourceUrls, source_checked_on: sourceCheckedOn } : {}),
  };
}
