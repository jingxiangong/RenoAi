import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { renderPriceMigration } from "./generate-price-migration.mjs";

const base = new URL("../data/pricing/", import.meta.url);
const legacyRows = JSON.parse(await readFile(new URL("price-knowledge-base.json", base), "utf8"));
const catalog = JSON.parse(await readFile(new URL("beta-price-catalog.json", base), "utf8"));
const strings = (values) => Array.isArray(values) && values.length > 0 && values.every((value) => typeof value === "string" && value.trim());
const range = (values) => Array.isArray(values) && values.length === 2
  && values.every((value) => Number.isSafeInteger(value) && value >= 0) && values[0] <= values[1];

const legacyCodes = new Set();
for (const row of legacyRows) {
  assert.ok(row.job_code && !legacyCodes.has(row.job_code), "Legacy job codes must be present and unique.");
  assert.ok(strings(row.affected_item) && strings(row.keywords), `${row.job_code} legacy matching terms are invalid.`);
  assert.ok(range([row.estimated_min_price, row.estimated_max_price]) && row.currency === "SGD", `${row.job_code} legacy range is invalid.`);
  legacyCodes.add(row.job_code);
}

assert.match(catalog.version, /^sg-beta-\d{4}-\d{2}-\d{2}\.\d+$/);
const codes = new Set();
for (const row of catalog.rows) {
  const { job_code: code, live } = row;
  assert.match(code, /^[A-Z][A-Z0-9_]+$/);
  assert.ok(!codes.has(code), `${code} must be unique.`);
  assert.ok(strings([row.trade, row.subtype, row.pricing_unit, row.scope]), `${code} work details are incomplete.`);
  assert.ok(["adjust", "repair", "replace", "service"].includes(row.work_goal), `${code} has an invalid goal.`);
  assert.ok(strings(row.items) && strings(row.symptoms) && strings(row.exclusions) && strings(row.recommendation_terms), `${code} matching rules are incomplete.`);
  assert.ok(row.required_context === undefined || (Array.isArray(row.required_context) && row.required_context.every(strings)), `${code} required context is invalid.`);
  assert.ok(range(row.demo_range), `${code} demo range is invalid.`);
  if (live) {
    assert.ok(strings([live.scope]), `${code} published scope is missing.`);
    assert.ok(range(live.range), `${code} published range is invalid.`);
    assert.ok(strings(live.property_types) && live.property_types.every((type) => ["HDB", "Condo", "Landed", "Other"].includes(type)), `${code} published property types are invalid.`);
    assert.ok(Array.isArray(live.required_context) && live.required_context.length > 0 && live.required_context.every(strings), `${code} verified scope must require specific evidence.`);
    assert.ok(strings(live.source_urls) && live.source_urls.every((url) => new URL(url).protocol === "https:"), `${code} published source URLs are invalid.`);
    assert.match(live.checked_on, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(!Number.isNaN(Date.parse(live.checked_on)) && new Date(live.checked_on).toISOString().slice(0, 10) === live.checked_on, `${code} source date is invalid.`);
  }
  codes.add(code);
}

const migrations = new URL("../supabase/migrations/", import.meta.url);
const publications = (await readdir(migrations)).filter((file) => /^\d{12}_(?:retire_legacy_price_catalog|publish_price_catalog)\.sql$/.test(file)).sort();
assert.ok(publications.length, "The public catalog migration is missing.");
const publicationSql = await Promise.all(publications.map((file) => readFile(new URL(file, migrations), "utf8")));
const versions = publicationSql.map((sql) => /^-- Generated from beta-price-catalog\.json \(([^)]+)\)\./.exec(sql)?.[1]);
assert.ok(versions.every(Boolean) && new Set(versions).size === versions.length, "Each catalog migration needs a distinct version.");
assert.equal(publicationSql.at(-1), renderPriceMigration(catalog), "Bump the catalog version and publish a new migration when catalog data changes.");
console.log(`Validated ${legacyRows.length} archived price rows and ${catalog.rows.length} scoped Beta jobs (${catalog.rows.filter(({ live }) => live).length} with verified prices).`);
