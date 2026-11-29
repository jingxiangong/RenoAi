import { readFileSync } from "node:fs";
import { matchPrice } from "../src/server/pricing/matcher.ts";

const catalog = JSON.parse(readFileSync(new URL("../data/pricing/beta-price-catalog.json", import.meta.url)));
const cases = JSON.parse(readFileSync(new URL("../tests/pricing/evaluation-cases.json", import.meta.url)));

const results = cases.map(({ id, item, symptom, property, condition, goal, work, mode, description, expected }) => {
  const brief = { property, affected_item: item, observed_problem: symptom, condition, customer_goal: goal, dynamic_details: {} };
  const result = matchPrice(brief, catalog, { mode: mode ?? "demo", description, recommendedWork: work ?? "" });
  const actual = result.available ? result.job_code : null;
  return { id, expected, actual, correct: actual === expected };
});

console.table(results);
const priced = results.filter(({ actual }) => actual !== null);
const noPriceExpected = results.filter(({ expected }) => expected === null);
const correctPrices = priced.filter(({ correct }) => correct);
const falsePrices = noPriceExpected.filter(({ actual }) => actual !== null);
console.log(`Priced cases: ${priced.length}/${results.length}`);
console.log(`Correct job among priced cases: ${correctPrices.length}/${priced.length}`);
console.log(`False prices among cases labeled unavailable: ${falsePrices.length}/${noPriceExpected.length}`);
if (results.some(({ correct }) => !correct)) process.exitCode = 1;
