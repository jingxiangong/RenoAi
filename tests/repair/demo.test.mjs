import assert from "node:assert/strict";
import "../support/register-app-modules.mjs";
import { test } from "node:test";

const { demoAnalysis, demoRepair } = await import("../../src/server/repair/demo.ts");
const {
  affectedItemQuestion, repairGoalQuestion, repairLocationQuestion, resolveClarification, symptomsQuestion,
} = await import("../../src/server/repair/clarification.ts");
const { hazardAssessment, problemSafetyText } = await import("../../src/server/repair/safety.ts");

const property = { id: "home", home_type: "HDB" };
const initialRound = { source: "demo", isLastRound: false, urgent: false };
const lastRound = { ...initialRound, isLastRound: true };
function brief(observed_problem, affected_item = "Door") {
  return { affected_item, observed_problem, customer_goal: "Restore normal use", dynamic_details: {} };
}

for (const description of [
  "The socket next to my bedroom door is sparking and smoking",
  "The bathroom socket got wet and now sparks.",
  "卧室门旁的插座冒火花和冒烟。",
  "The bathroom plug point next to the door is wet.",
  "The socket by the door smells of burning.",
]) {
  test(`demo puts electrical hazards before selected door category: ${description}`, () => {
    const analysis = demoAnalysis({ request_id: "request", property, description, category_hint: "Door / cabinet" });
    assert.equal(analysis.problem_brief.affected_item, "Power socket");
    assert.equal(analysis.is_complete, true);
    const result = demoRepair(analysis.problem_brief);
    assert.equal(result.urgency, "High");
    assert.equal(result.site_visit_required, true);
    assert.match(result.recommended_work, /licensed electrician/);
    assert.doesNotMatch(result.recommended_work, /hinge|align|trim/);
  });
}

test("the original report supplies hazard evidence even when the revised brief omits it", () => {
  const problem = brief("Bedroom door won't close");
  const description = "The door won't close. The power socket beside it smells burnt.";
  assert.equal(demoRepair(problem, description).urgency, "High");
  assert.equal(hazardAssessment(problemSafetyText(problem, description)).urgency, "High");
});

test("a safety issue in the homeowner's revised goal still takes priority", () => {
  const problem = { ...brief("Bedroom door rubbing against the floor"), customer_goal: "Make the nearby wet power socket safe." };
  assert.equal(demoRepair(problem).urgency, "High");
});

test("the hazard guard retains a raw follow-up answer left out of the confirmed brief", () => {
  const problem = brief("Bedroom door rubbing the floor");
  const text = problemSafetyText(problem, "The door sticks", ["The plug point beside it is crackling."]);
  assert.equal(hazardAssessment(text).urgency, "High");
});

test("an incomplete or negated door symptom receives an inspection instead of a low-urgency adjustment", () => {
  for (const text of ["Something is wrong with the door", "Door is not sticking", "Glass door is sticking"]) {
    const result = demoRepair(brief(text));
    assert.equal(result.site_visit_required, true);
    assert.equal(result.urgency, "Medium");
    assert.equal(result.confidence, "Low");
    assert.doesNotMatch(result.recommended_work, /adjust|trim/);
  }
});

test("an ordinary rubbing door retains a low-urgency alignment assessment", () => {
  const result = demoRepair(brief("My bedroom door rubs against the floor and will not close properly."));
  assert.equal(result.urgency, "Low");
  assert.match(result.recommended_work, /adjust the door alignment/);
  assert.doesNotMatch(result.recommended_work, /trim/);
});

test("a known door issue asks what work the owner wants, then preserves the answer", () => {
  const input = { request_id: "request", property, description: "The bedroom door rubs against the floor." };
  const initial = resolveClarification(demoAnalysis(input), initialRound);
  assert.equal(initial.problem_brief.customer_goal, "Unknown");
  assert.deepEqual(initial.missing_questions, [repairGoalQuestion]);
  assert.equal(initial.is_complete, false);
  assert.equal(demoRepair(initial.problem_brief).urgency, "Medium");

  const clarified = resolveClarification(demoAnalysis({
    ...input,
    existing_problem_brief: initial.problem_brief,
    clarification_history: [{ question: repairGoalQuestion, answer: "Inspect it first." }],
  }), lastRound);
  assert.match(clarified.problem_brief.customer_goal, /inspect/i);
  assert.deepEqual(clarified.missing_questions, []);
  assert.doesNotMatch(demoRepair(clarified.problem_brief).recommended_work, /adjust|replace/);

  const unknownGoal = resolveClarification(demoAnalysis({
    ...input,
    existing_problem_brief: initial.problem_brief,
    clarification_history: [{ question: repairGoalQuestion, answer: "Not sure" }],
  }), lastRound);
  assert.equal(unknownGoal.problem_brief.customer_goal, "Unknown");
  assert.deepEqual(unknownGoal.missing_questions, []);
});

test("a possible gas leak gets gas-specific urgent guidance before routine electrical work", () => {
  for (const description of ["I smell gas and the socket sparks", "厨房里闻到燃气味"]) {
    const result = hazardAssessment(description);
    assert.equal(result.likely_issue, "Possible gas leak");
    assert.equal(result.urgency, "High");
    assert.match(result.recommended_work, /safe location/);
    assert.match(result.recommended_work, /Avoid flames and electrical switches/);
  }
});

test("Demo uses explicit follow-up answers even when their wording is outside preset matches", () => {
  const input = { request_id: "request", property, description: "It broke" };
  const initial = demoAnalysis(input);
  assert.ok(!initial.is_complete);
  const clarified = resolveClarification(demoAnalysis({
    ...input,
    existing_problem_brief: initial.problem_brief,
    clarification_history: [
      { question: affectedItemQuestion, answer: "Dining chair" },
      { question: repairLocationQuestion, answer: "Hallway" },
      { question: symptomsQuestion, answer: "One leg snapped." },
    ],
  }), lastRound);
  assert.equal(clarified.problem_brief.affected_item, "Dining chair");
  assert.equal(clarified.problem_brief.location, "Hallway");
  assert.equal(clarified.problem_brief.observed_problem, "One leg snapped.");
  assert.deepEqual(clarified.missing_questions, []);
});

test("long clarification remains schema-valid and preserves a hazard seen at the end", async () => {
  const { ProblemAnalysisSchema } = await import("../../src/schemas/problem-brief.schema.ts");
  const analysis = demoAnalysis({
    request_id: "request",
    property,
    description: "The bedroom door does not close.",
    clarification_history: [
      { question: "What happens?", answer: "Detail. ".repeat(60) },
      { question: "What else do you notice?", answer: `${"Another detail. ".repeat(24)} The nearby socket is sparking and smoking.` },
    ],
  });
  assert.equal(ProblemAnalysisSchema.safeParse(analysis).success, true);
  assert.equal(demoRepair(analysis.problem_brief).urgency, "High");
});
