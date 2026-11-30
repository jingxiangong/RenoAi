import "server-only";

import { RepairApiError } from "@/server/http/repair-error";
import { createRenoPrivateSupabase } from "@/server/supabase";
import { analysisStatusLimit, qwenLimits, type AnalysisSource } from "./config";

export type QwenStage = "extract" | "clarify" | "repair";
export type QwenUsage = Partial<Record<"prompt_tokens" | "completion_tokens" | "total_tokens", number>>;
export type ProviderReceipt = { httpStatus?: number; outputValid?: boolean };

type OperationKey = {
  ownerId: string;
  requestId: string;
  revision: number;
  stage: QwenStage;
};

export type OperationOutcome =
  | { state: "pending" }
  | { state: "complete"; request: unknown };

type Claim = { state: "claimed" } | OperationOutcome;

const quotaMessages: Record<string, string> = {
  clarification_limit: "This repair has already used its AI follow-up. Review the current brief to continue.",
  request_limit: "This repair has reached its AI limit for this step.",
  account_limit: "You have reached your daily AI limit. Try again after midnight UTC.",
  site_limit: "RenoAI has reached its daily AI limit. Try again after midnight UTC.",
  concurrent_limit: "Another analysis is already running for this account. Try again shortly.",
  frequency_limit: "Too many new analyses in the last minute. Wait a minute and try again.",
  status_frequency_limit: "Analysis status is being checked too often. Wait a minute and check again.",
  beta_limit: "RenoAI has reached its total Beta AI allowance. New model calls are paused.",
};

export class QwenUnknownOutcome extends RepairApiError {
  constructor() {
    super(502, "The model outcome is unknown. This operation will not be submitted again automatically.");
  }
}

export class RetryablePreparationError extends RepairApiError {
  constructor(status: 409 | 503, message: string) {
    super(status, message);
  }
}

function validateOutcome(value: unknown): { state: string; request?: unknown; status?: number; message?: string } {
  if (typeof value !== "object" || value === null || !("state" in value) || typeof value.state !== "string") {
    throw new RepairApiError(503, "Analysis could not check its saved operation. Check again shortly.");
  }
  return value as ReturnType<typeof validateOutcome>;
}

function operationKey({ ownerId, requestId, revision, stage }: OperationKey) {
  return { p_owner_id: ownerId, p_request_id: requestId, p_revision: revision, p_stage: stage };
}

export async function claimRepairOperation(key: OperationKey, options: {
  quotaId: string;
  source: AnalysisSource;
  usesModel: boolean;
  fingerprint: string;
  startAllowed: boolean;
  statusOnly?: boolean;
  unavailableMessage: string;
}): Promise<Claim> {
  let result: ReturnType<typeof validateOutcome>;
  try {
    const { data, error } = await createRenoPrivateSupabase().rpc("reno_claim_repair_operation", {
      ...operationKey(key),
      p_account_id: options.quotaId,
      p_source: options.source,
      p_uses_model: options.usesModel,
      p_fingerprint: options.fingerprint,
      p_start_allowed: options.startAllowed,
      ...qwenLimits(),
      p_status_limit: analysisStatusLimit(),
      p_status_only: options.statusOnly ?? false,
    }).abortSignal(AbortSignal.timeout(5_000));
    if (error && error.code !== "PT429") throw error;
    result = error ? { state: "beta_limit" } : validateOutcome(data);
  } catch {
    console.error("RenoAI operation or quota check unavailable");
    throw new RepairApiError(503, "Analysis is unavailable because operations and usage limits could not be checked.");
  }
  switch (result.state) {
    case "claimed":
    case "pending":
      return { state: result.state };
    case "complete":
      return { state: "complete", request: result.request };
    case "unknown":
      throw new QwenUnknownOutcome();
    case "failed":
      throw new RepairApiError(result.status === 429 || result.status === 503 || result.status === 409 ? result.status : 502,
        result.message || "The saved analysis operation failed.");
    case "not_found":
      throw new RepairApiError(404, "This repair or its home is no longer available.");
    case "stale":
      throw new RepairApiError(409, "This repair changed. Reopen it to continue from the current version.");
    case "conflict":
      throw new RepairApiError(409, "Another tab submitted different answers for this repair. Reopen the repair to continue.");
    case "unavailable":
      throw new RepairApiError(503, options.unavailableMessage);
    default: {
      const message = Object.hasOwn(quotaMessages, result.state) ? quotaMessages[result.state] : undefined;
      if (message) throw new RepairApiError(429, message);
      throw new RepairApiError(503, "Analysis could not check its saved operation.");
    }
  }
}

export async function finishRepairOperation(key: OperationKey, result:
  | { data: object }
  | { error: unknown },
  usage?: QwenUsage,
  receipt?: ProviderReceipt,
): Promise<OperationOutcome> {
  const outcome = "data" in result ? "complete" : result.error instanceof QwenUnknownOutcome ? "unknown" : "failed";
  const error = "error" in result && result.error instanceof RepairApiError ? result.error : undefined;
  const category = outcome === "complete" ? null : outcome === "unknown" ? "provider_outcome_unknown"
    : error instanceof RetryablePreparationError ? "pre_dispatch_retryable" : "operation_failed";
  const { data, error: databaseError } = await createRenoPrivateSupabase().rpc("reno_finish_repair_operation", {
    ...operationKey(key),
    p_outcome: outcome,
    p_data: "data" in result ? result.data : null,
    p_error_category: category,
    p_error_status: error?.status ?? null,
    p_error_message: error?.message ?? null,
    p_usage: usage ?? null,
    p_provider_http_status: receipt?.httpStatus ?? null,
    p_provider_output_valid: receipt?.outputValid ?? null,
  }).abortSignal(AbortSignal.timeout(5_000));
  if (databaseError) {
    throw new RepairApiError(503, "Analysis could not confirm its saved outcome. Check this operation again.");
  }
  const saved = validateOutcome(data);
  if (saved.state === "complete") return { state: "complete", request: saved.request };
  if (saved.state === "stale") {
    throw new RepairApiError(409, "This repair was changed or deleted before the analysis finished.");
  }
  if (saved.state === "unknown") throw new QwenUnknownOutcome();
  if (error) throw error;
  throw new RepairApiError(502, "The analysis could not be completed. Open the repair to see its current state.");
}

export async function beginQwenDispatch(key: OperationKey) {
  const { data, error } = await createRenoPrivateSupabase().rpc("reno_begin_qwen_dispatch", operationKey(key))
    .abortSignal(AbortSignal.timeout(5_000));
  if (error) throw new RetryablePreparationError(503, "Analysis could not verify its reservation before dispatch.");
  if (data !== true) throw new RepairApiError(409, "This analysis changed or expired before sending a model request.");
}
