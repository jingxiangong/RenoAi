import assert from "node:assert/strict";
import test from "node:test";
import { verifiedLegacyGoogleEmail } from "../../src/lib/legacy-google-email.ts";
import { safeLoginCallback } from "../../src/lib/login-callback.ts";

test("sign-in preserves protected internal deep links", () => {
  assert.equal(safeLoginCallback("/requests/older_repair/contractor?mode=print#details"), "/requests/older_repair/contractor?mode=print#details");
  assert.equal(safeLoginCallback("/home?draft=a"), "/home?draft=a");
});

test("sign-in rejects external, ambiguous, and unrelated return destinations", () => {
  for (const value of [undefined, ["/home"], "/login", "https://outside.invalid", "//outside.invalid", "/\\outside.invalid",
    "/home/..//outside.invalid", "/api/auth/signout", "/%2f%2foutside.invalid", "/home" + " ".repeat(4096)]) {
    assert.equal(safeLoginCallback(value), "/onboarding");
  }
});

test("automatic email-keyed legacy claims require a verified personal Gmail address", () => {
  assert.equal(verifiedLegacyGoogleEmail(" Owner.Name@gmail.com ", true), "owner.name@gmail.com");
  assert.equal(verifiedLegacyGoogleEmail("owner.name@gmail.com", false), null);
  assert.equal(verifiedLegacyGoogleEmail("reassigned@workspace.invalid", true), null);
  assert.equal(verifiedLegacyGoogleEmail("old@gmail.com.outside.invalid", true), null);
  assert.equal(verifiedLegacyGoogleEmail("alias@gmail.com@gmail.com", true), null);
  assert.equal(verifiedLegacyGoogleEmail(undefined, true), null);
});
