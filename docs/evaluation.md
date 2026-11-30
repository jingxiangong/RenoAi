# Pricing evaluation

Run `npm run evaluate:pricing` on Node.js 24. It exercises the production matching rules against 34 hand-labeled briefs and repair recommendations. A mismatch exits with code 1. CI also runs the test assertions and validates the active catalog against the latest published migration.

| Measure | Result on the synthetic cases |
| --- | ---: |
| Cases receiving a price | 10 / 34 |
| Correct jobs among priced cases | 10 / 10 |
| Cases priced despite an unavailable label | 0 / 24 |

The cases cover positive and negated door symptoms, competing jobs, concealed plumbing, structural cracks, specific light fixtures, conflicting repair and replacement goals, unclear and multiple quantities, safety concerns, and mismatched recommendations. The English phrase rules abstain when they cannot establish a single in-scope job. The cases test matching behavior. A site inspection determines actual work and cost.

## Beta catalog

`data/pricing/beta-price-catalog.json` is the versioned source for the app. Version `sg-beta-2026-11-30.1` has nine scoped Demo jobs whose illustrative ranges come from the older bundle. Live pricing is available for one narrow scope.

| Work | Published range | Included | Excluded |
| --- | --- | --- | --- |
| Existing standard hinged HDB bedroom door alignment | S$60–120 per door | Adjust one ordinary door using the existing hinges | Parts, door or hinge replacement, planing, frame repair, fire-rated and non-swing doors, multiple units |

HomeySG lists S$60–120 for simple alignment, hinge tightening or handle refits, with parts such as hinges charged separately. RK E&C lists S$60–120 per door for HDB hinge or alignment work. Both guides were rechecked on 2026-11-30. The app uses their shared range for the narrower alignment scope above. The confirmed brief must establish the work goal and scope, and the recommended work must fit the same job. Inspection-only goals, damaged hardware or frames, and hazards present in the intake or clarification answers can rule out a price. [HomeySG door pricing](https://www.homeysg.com/services/door-repair-singapore/) · [RK E&C HDB door pricing](https://rkec.sg/guides/hdb-door-repair-replacement-cost/)

The archived 51-row bundle and 49-row review queue preserve prior research decisions. The archived ranges lack raw source records and have passed structural validation only. The app serves the checked-in active version directly. The read-only Supabase `reno_price_catalog` view publishes only rates backed by sources at that version. A saved result remains a snapshot and includes its source status and catalog version where available.

## Publish a catalog revision

1. Update the active JSON and bump its version. Record each live price's provider URLs, check date, scope, exclusions and unit. Remove withdrawn live rates or jobs from the new version.
2. Run `npm run generate:price-migration -- <next-migration-id>_publish_price_catalog.sql`. The command creates a new file and refuses to overwrite a migration. The view replacement publishes the full current set of verified rows. Its checksum covers the complete catalog, including Demo-only entries.
3. Run `node scripts/validate-pricing.mjs`, `npm run evaluate:pricing` and `npm test`. Apply the migration and deploy the app revision together. Retire previous deployments to end traffic to their older catalog bundles.
