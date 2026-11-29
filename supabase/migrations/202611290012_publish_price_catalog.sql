-- Generated from beta-price-catalog.json (sg-beta-2026-11-29.2).
-- Complete catalog SHA-256: bfdd8cd8d9c7df790c6a39d85d34b5f060133d5473c9f4ed3f6d448297ff4611
-- Existing result snapshots and the historical catalog remain intact.
revoke all on public.reno_price_knowledge from public, anon, authenticated;
drop policy if exists "Public read access to RenoAI price knowledge" on public.reno_price_knowledge;

-- Complete replacement removes entries retired from the current release.
create or replace view public.reno_price_catalog with (security_invoker = true) as
select * from (values
  (
    'sg-beta-2026-11-29.2', 'DOOR_ALIGNMENT', 'Handyman',
    'Swing-door alignment', 'adjust', 'per door',
    'Align one existing standard hinged HDB bedroom door using the existing hinges. Parts, planing, and frame repair are excluded. Price is indicative and based on published provider ranges.', 60, 120,
    'SGD', 'verified', array['HDB']::text[],
    array['sliding door', 'bifold door', 'bi fold door', 'cabinet door', 'wardrobe door', 'glass door', 'main door', 'front door', 'entrance door', 'fire rated', 'door closer', 'door handle', 'door lock', 'rotten', 'swollen', 'planing', 'termite', 'broken hinge', 'cracked hinge', 'frame damage', 'plane', 'trim', 'rebuild frame', 'steel door', 'steel frame', 'metal door', 'metal frame', 'automatic door', 'security door', 'gate', 'water damage', 'water damaged', 'frame rot', 'frame rotten', 'loose frame', 'damaged frame']::text[], array['https://www.homeysg.com/services/door-repair-singapore/', 'https://rkec.sg/guides/hdb-door-repair-replacement-cost/']::text[], '2026-11-29'::date
  )
) as catalog (
  catalog_version, job_code, trade, subtype, work_goal, pricing_unit, scope,
  estimated_min_price, estimated_max_price, currency, source_status,
  property_types, exclusions, source_urls, source_checked_on
);

revoke all on public.reno_price_catalog from public, anon, authenticated;
grant select on public.reno_price_catalog to anon, authenticated;
