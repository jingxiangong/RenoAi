import assert from "node:assert/strict";
import { test } from "node:test";
import { analysisSourceLabel, priceDisplay } from "../../src/features/repair/project/report-presentation.ts";

const range = {
  available: true, currency: "SGD", estimated_min_price: 50, estimated_max_price: 100,
};

test("report prices require a verified source except for labeled Demo ranges", () => {
  assert.equal(priceDisplay(range, undefined).range, "Unavailable");
  assert.equal(priceDisplay({ ...range, source_status: "demo_only" }, "live").range, "Unavailable");
  assert.deepEqual(priceDisplay({ ...range, source_status: "demo_only" }, "demo"), {
    label: "Demo price range", range: "S$50 – S$100", reason: undefined,
  });
  assert.equal(priceDisplay({ ...range, source_status: "verified" }, "live").label, "Indicative price range");
  const unavailable = { ...range, available: false, estimated_min_price: null, estimated_max_price: null, unavailable_reason: "Scope unclear." };
  assert.equal(priceDisplay(unavailable, "live").reason, "Scope unclear.");
  assert.equal(analysisSourceLabel("demo"), "Demo assessment");
  assert.equal(analysisSourceLabel("live"), "Live AI assessment");
  assert.equal(analysisSourceLabel(undefined), "Assessment source unavailable");
});
