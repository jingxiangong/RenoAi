import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PriceResultSchema } from "../../src/schemas/price-result.schema.ts";
import { matchPrice } from "../../src/server/pricing/matcher.ts";

const catalog = JSON.parse(readFileSync(new URL("../../data/pricing/beta-price-catalog.json", import.meta.url)));
const cases = JSON.parse(readFileSync(new URL("./evaluation-cases.json", import.meta.url)));

for (const { id, item, symptom, property, condition, goal, work, mode, description, expected } of cases) {
  test(`price scope: ${id}`, () => {
    const brief = { property, affected_item: item, observed_problem: symptom, condition, customer_goal: goal, dynamic_details: {} };
    const result = matchPrice(brief, catalog, { mode: mode ?? "demo", description, recommendedWork: work ?? "" });
    assert.equal(PriceResultSchema.safeParse(result).success, true);
    assert.equal(result.available ? result.job_code : null, expected);
    assert.equal(result.currency, "SGD");
    assert.equal(result.catalog_version, catalog.version);
    if (!expected) {
      assert.equal(result.available, false);
      assert.equal(result.estimated_min_price, null);
      assert.equal(result.estimated_max_price, null);
      assert.equal(result.source_status, "unavailable");
      assert.ok(result.unavailable_reason);
    }
  });
}

test("demo prices preserve trade, scope, unit, catalog version and illustrative provenance", () => {
  const result = matchPrice({
    affected_item: "door", observed_problem: "door rubbing floor", dynamic_details: {},
  }, catalog, { mode: "demo", recommendedWork: "Adjust the door alignment." });
  assert.equal(result.job_code, "DOOR_ALIGNMENT");
  assert.deepEqual([result.estimated_min_price, result.estimated_max_price], [50, 120]);
  assert.equal(result.source_status, "demo_only");
  assert.equal(result.trade, "Handyman");
  assert.equal(result.subtype, "Swing-door alignment");
  assert.equal(result.pricing_unit, "per door");
  assert.match(result.scope, /planing/);
  assert.equal(result.source_urls, undefined);
});

test("live prices include scope and the provenance of their narrower rate", () => {
  const result = matchPrice({
    property: "HDB",
    affected_item: "bedroom door",
    observed_problem: "One existing hinged bedroom door rubs against the floor",
    customer_goal: "Adjust the door alignment",
    dynamic_details: {},
  }, catalog, { mode: "live", recommendedWork: "Adjust the door alignment." });
  assert.deepEqual([result.estimated_min_price, result.estimated_max_price], [60, 120]);
  assert.equal(result.source_status, "verified");
  assert.equal(result.source_checked_on, "2026-11-29");
  assert.match(result.scope, /HDB bedroom door/);
  assert.equal(result.source_urls.length, 2);
  assert.equal(PriceResultSchema.safeParse({ ...result, source_checked_on: undefined }).success, false);
  assert.equal(PriceResultSchema.safeParse({ ...result, source_urls: ["javascript:alert(1)"] }).success, false);
});

test("historical estimates without provenance remain valid records", () => {
  assert.equal(PriceResultSchema.safeParse({
    estimated_min_price: 50, estimated_max_price: 120, currency: "SGD", available: true,
  }).success, true);
});

test("extra frame work prevents quoting the door alignment range", () => {
  const price = matchPrice({
    affected_item: "door", observed_problem: "door rubbing floor", dynamic_details: {},
  }, catalog, { mode: "demo", recommendedWork: "Adjust the door alignment and install a new frame." });
  assert.equal(price.available, false);
  assert.match(price.unavailable_reason, /recommended work/);
});
