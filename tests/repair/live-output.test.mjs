import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { analysisSourceLabel } from "../../src/features/repair/project/report-presentation.ts";
import { LiveProblemAnalysisSchema } from "../../src/schemas/problem-brief.schema.ts";
import { LiveRepairResultSchema, RepairResultSchema } from "../../src/schemas/repair-result.schema.ts";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith("/project-brief.schema.ts") && specifier.startsWith(".")) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
const { ProjectBriefSchema } = await import("../../src/schemas/project-brief.schema.ts");

const providerResult = {
  likely_issue: "Cause needs an inspection",
  urgency: "Medium",
  recommended_work: "Have a qualified contractor inspect the affected area.",
  estimated_duration: "To be confirmed after inspection",
  site_visit_required: false,
  confidence: "Low",
};
const problemBrief = {
  request_id: "request",
  property_id: "home",
  property: "HDB",
  location: "Bedroom",
  affected_item: "Door",
  observed_problem: "Door rubs against the floor",
  customer_goal: "Unknown",
  dynamic_details: {},
};

test("live output requires substantive text without invalidating historical records", () => {
  for (const field of ["likely_issue", "recommended_work", "estimated_duration"]) {
    const missing = { ...providerResult, [field]: " \n " };
    assert.equal(LiveRepairResultSchema.safeParse(missing).success, false, field);
    assert.equal(RepairResultSchema.safeParse(missing).success, true, field);
  }
  for (const field of ["urgency", "confidence", "site_visit_required"]) {
    assert.equal(LiveRepairResultSchema.safeParse({ ...providerResult, [field]: undefined }).success, false, field);
  }
  assert.equal(LiveRepairResultSchema.safeParse({ ...providerResult, recommended_work: "Unknown." }).success, false);
});

test("low-confidence and urgent provider output require on-site assessment", () => {
  assert.equal(LiveRepairResultSchema.parse(providerResult).site_visit_required, true);
  assert.equal(LiveRepairResultSchema.parse({
    ...providerResult, urgency: "High", confidence: "High",
  }).site_visit_required, true);
  assert.equal(LiveRepairResultSchema.parse({
    ...providerResult, urgency: "Low", confidence: "High",
  }).site_visit_required, false);
  assert.deepEqual(LiveRepairResultSchema.parse({
    ...providerResult, likely_issue: "Unknown", urgency: "Low", confidence: "High",
  }), {
    ...providerResult, likely_issue: "Unknown", urgency: "Medium", confidence: "Low", site_visit_required: true,
  });
});

test("model recommendations cannot supply an unverified price range", () => {
  for (const amount of ["S$80–120", "SGD 80", "80 Singapore dollars", "80 dollars"]) {
    const recommended_work = `Ask a contractor to inspect the area. The job should cost ${amount}.`;
    assert.equal(LiveRepairResultSchema.safeParse({ ...providerResult, recommended_work }).success, false, amount);
  }
  assert.equal(LiveRepairResultSchema.safeParse({ ...providerResult, estimated_duration: "1–2 hours" }).success, true);
});

test("live extraction accepts explicit unknowns but rejects blank factual fields", () => {
  const problem_brief = { ...problemBrief, location: " Unknown " };
  const output = { problem_brief, is_complete: false, missing_questions: [] };
  assert.equal(LiveProblemAnalysisSchema.parse(output).problem_brief.location, "Unknown");
  for (const field of ["location", "affected_item", "observed_problem", "customer_goal"]) {
    assert.equal(LiveProblemAnalysisSchema.safeParse({
      ...output, problem_brief: { ...problem_brief, [field]: "  " },
    }).success, false, field);
  }
  assert.deepEqual(LiveProblemAnalysisSchema.parse({
    ...output, is_complete: true, missing_questions: ["When did this start?"],
  }).missing_questions, ["When did this start?"]);
});

test("saved safety guidance is distinguishable from Demo, model and legacy results", () => {
  const project = {
    request_id: "request",
    status: "ready",
    problem: problemBrief,
    repair: providerResult,
    pricing: { estimated_min_price: null, estimated_max_price: null, currency: "SGD", available: false },
    evidence: { photos: [], videos: [] },
    user_confirmation: { confirmed: true, confirmed_at: "2026-11-29T00:00:00Z", brief_version: 1 },
  };
  const labels = [
    [{ source: "live", assessment_method: "safety_rule" }, "Live workflow · Safety guidance"],
    [{ source: "demo", assessment_method: "safety_rule" }, "Demo assessment"],
    [{ source: "live" }, "Live AI assessment"],
    [{}, "Assessment source unavailable"],
  ];
  for (const [origin, expected] of labels) {
    const saved = ProjectBriefSchema.parse(JSON.parse(JSON.stringify({ ...project, ...origin })));
    assert.equal(saved.assessment_method, origin.assessment_method);
    assert.equal(analysisSourceLabel(saved.source, saved.assessment_method), expected);
  }
});
