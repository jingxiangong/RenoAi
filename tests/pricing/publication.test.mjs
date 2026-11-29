import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("changing a Demo-only rate requires publishing a new catalog version", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "renoai-catalog-validation-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  for (const directory of ["scripts", "data/pricing", "supabase/migrations"]) {
    await cp(new URL(`../../${directory}`, import.meta.url), join(workspace, directory), { recursive: true });
  }

  const validate = () => spawnSync(process.execPath, ["scripts/validate-pricing.mjs"], { cwd: workspace, encoding: "utf8" });
  const publish = (file) => spawnSync(process.execPath, ["scripts/generate-price-migration.mjs", file], {
    cwd: workspace,
    encoding: "utf8",
  });
  assert.equal(validate().status, 0);

  const path = join(workspace, "data/pricing/beta-price-catalog.json");
  const catalog = JSON.parse(await readFile(path, "utf8"));
  const demoOnly = catalog.rows.find((row) => !row.live);
  demoOnly.demo_range[1] += 1;
  await writeFile(path, JSON.stringify(catalog));
  const unpublished = validate();
  assert.equal(unpublished.status, 1);
  assert.match(unpublished.stderr, /Bump the catalog version/);

  const filename = "999999999999_publish_price_catalog.sql";
  assert.equal(publish(filename).status, 0);
  const duplicated = validate();
  assert.equal(duplicated.status, 1);
  assert.match(duplicated.stderr, /distinct version/);
  await rm(join(workspace, "supabase/migrations", filename));

  const [prefix, revision] = catalog.version.split(".");
  catalog.version = `${prefix}.${Number(revision) + 1}`;
  await writeFile(path, JSON.stringify(catalog));
  assert.equal(publish(filename).status, 0);
  assert.equal(validate().status, 0);
});
