import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const catalogFile = new URL("../data/pricing/beta-price-catalog.json", import.meta.url);
const migrations = new URL("../supabase/migrations/", import.meta.url);
const sqlString = (value) => `'${value.replaceAll("'", "''")}'`;
const sqlArray = (values) => `array[${values.map(sqlString).join(", ")}]::text[]`;

function catalogDigest(catalog) {
  const canonical = JSON.stringify(catalog, (_key, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function renderPriceMigration(catalog) {
  const liveRows = catalog.rows.filter(({ live }) => live).map((row) => `(
    ${sqlString(catalog.version)}, ${sqlString(row.job_code)}, ${sqlString(row.trade)},
    ${sqlString(row.subtype)}, ${sqlString(row.work_goal)}, ${sqlString(row.pricing_unit)},
    ${sqlString(row.live.scope)}, ${row.live.range[0]}, ${row.live.range[1]},
    'SGD', 'verified', ${sqlArray(row.live.property_types)},
    ${sqlArray(row.exclusions)}, ${sqlArray(row.live.source_urls)}, ${sqlString(row.live.checked_on)}::date
  )`).join(",\n  ");

  return `-- Generated from beta-price-catalog.json (${catalog.version}).
-- Complete catalog SHA-256: ${catalogDigest(catalog)}
-- Existing result snapshots and the historical catalog remain intact.
revoke all on public.reno_price_knowledge from public, anon, authenticated;
drop policy if exists "Public read access to RenoAI price knowledge" on public.reno_price_knowledge;

-- Complete replacement removes entries retired from the current release.
create or replace view public.reno_price_catalog with (security_invoker = true) as
${liveRows ? `select * from (values
  ${liveRows}
) as catalog (
  catalog_version, job_code, trade, subtype, work_goal, pricing_unit, scope,
  estimated_min_price, estimated_max_price, currency, source_status,
  property_types, exclusions, source_urls, source_checked_on
)` : `select null::text as catalog_version, null::text as job_code,
  null::text as trade, null::text as subtype, null::text as work_goal,
  null::text as pricing_unit, null::text as scope, null::integer as estimated_min_price,
  null::integer as estimated_max_price, null::text as currency, null::text as source_status,
  null::text[] as property_types, null::text[] as exclusions,
  null::text[] as source_urls, null::date as source_checked_on
where false`};

revoke all on public.reno_price_catalog from public, anon, authenticated;
grant select on public.reno_price_catalog to anon, authenticated;
`;
}

if (import.meta.main) {
  const [name] = process.argv.slice(2);
  if (!/^\d{12}_(?:retire_legacy_price_catalog|publish_price_catalog)\.sql$/.test(name ?? "") || !name || name < "202611290007_") {
    throw new Error("Pass a new beta migration filename, for example 202611290008_publish_price_catalog.sql.");
  }
  const catalog = JSON.parse(readFileSync(catalogFile, "utf8"));
  writeFileSync(new URL(name, migrations), renderPriceMigration(catalog), { flag: "wx" });
  console.log(`Wrote ${catalog.version} to ${name}`);
}
