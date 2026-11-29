import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import type { ProblemBrief } from "@/schemas/problem-brief.schema";
import { RepairApiError } from "@/server/http/repair-error";

function proofFor(scope: string, problem: ProblemBrief, briefVersion: number, confirmedAt: string) {
  const secret = process.env.AUTH_SECRET?.trim();
  if (!secret) throw new RepairApiError(503, "Local confirmation is unavailable.");
  const dynamicDetails = Object.entries(problem.dynamic_details).sort(([left], [right]) => left.localeCompare(right));
  return createHmac("sha256", secret)
    .update(JSON.stringify(["renoai-demo-confirmation", scope, briefVersion, confirmedAt, { ...problem, dynamic_details: dynamicDetails }]))
    .digest("hex");
}

export function createLocalConfirmation(scope: string, problem: ProblemBrief, briefVersion: number) {
  const confirmed_at = new Date().toISOString();
  return { confirmed: true as const, confirmed_at, brief_version: briefVersion, proof: proofFor(scope, problem, briefVersion, confirmed_at) };
}

export function checkLocalConfirmation(
  scope: string,
  problem: ProblemBrief,
  confirmation: ReturnType<typeof createLocalConfirmation>,
) {
  const expected = proofFor(scope, problem, confirmation.brief_version, confirmation.confirmed_at);
  if (!timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(confirmation.proof, "hex"))) {
    throw new RepairApiError(409, "This exact repair brief has not been confirmed. Return to review and confirm it.");
  }
}
