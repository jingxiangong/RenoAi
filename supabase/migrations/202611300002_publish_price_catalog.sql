-- Generated from beta-price-catalog.json (sg-beta-2026-11-30.1).
-- Complete catalog SHA-256: c8ecd52da238a56f1d9d37d83ccd18130cceff2a2181859f09781d6fe8702a8f
-- Existing result snapshots and the historical catalog remain intact.
revoke all on public.reno_price_knowledge from public, anon, authenticated;
drop policy if exists "Public read access to RenoAI price knowledge" on public.reno_price_knowledge;

-- Complete replacement removes entries retired from the current release.
create or replace view public.reno_price_catalog with (security_invoker = true) as
select * from (values
  (
    'sg-beta-2026-11-30.1', 'DOOR_ALIGNMENT', 'Handyman',
    'Swing-door alignment', 'adjust', 'per door',
    'Align one existing standard hinged HDB bedroom door using the existing hinges. Parts, planing, and frame repair are excluded. Price is indicative and based on published provider ranges.', 60, 120,
    'SGD', 'verified', array['HDB']::text[],
    array['sliding door', 'bifold door', 'bi fold door', 'cabinet door', 'wardrobe door', 'glass door', 'main door', 'front door', 'entrance door', 'fire rated', 'door closer', 'door handle', 'door lock', 'rotten', 'swollen', 'planing', 'termite', 'broken hinge', 'broken hinges', 'cracked hinge', 'cracked hinges', 'damaged hinge', 'damaged hinges', 'hinge broken', 'hinge cracked', 'hinge is broken', 'hinge is cracked', 'hinge is damaged', 'hinges are broken', 'hinges are cracked', 'hinges are damaged', 'hinge needs replacing', 'hinge needs replacement', 'needs a new hinge', 'cracked door', 'door is cracked', 'door is split', 'frame damage', 'frame is damaged', 'frame is cracked', 'cracked frame', 'plane', 'trim', 'rebuild frame', 'steel door', 'steel frame', 'metal door', 'metal frame', 'automatic door', 'security door', 'gate', 'water damage', 'water damaged', 'frame rot', 'frame rotten', 'loose frame', 'damaged frame']::text[], array['https://www.homeysg.com/services/door-repair-singapore/', 'https://rkec.sg/guides/hdb-door-repair-replacement-cost/']::text[], '2026-11-30'::date
  )
) as catalog (
  catalog_version, job_code, trade, subtype, work_goal, pricing_unit, scope,
  estimated_min_price, estimated_max_price, currency, source_status,
  property_types, exclusions, source_urls, source_checked_on
);

revoke all on public.reno_price_catalog from public, anon, authenticated;
grant select on public.reno_price_catalog to anon, authenticated;
