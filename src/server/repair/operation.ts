import type { OperationOutcome, QwenUsage } from "../ai/qwen-quota";

export type RepairOperationRequest = { signal: AbortSignal; preparationSignal: AbortSignal };

type OperationResult = { data: object } | { error: unknown };

export async function executeClaimedOperation(
  claim: () => Promise<{ state: "claimed" } | OperationOutcome>,
  run: (onUsage: (usage: QwenUsage) => void) => Promise<object>,
  finish: (result: OperationResult, usage?: QwenUsage) => Promise<OperationOutcome>,
): Promise<OperationOutcome> {
  const outcome = await claim();
  if (outcome.state !== "claimed") return outcome;

  let usage: QwenUsage | undefined;
  let result: OperationResult;
  try {
    result = { data: await run((reportedUsage) => { usage = reportedUsage; }) };
  } catch (error) {
    result = { error };
  }
  return finish(result, usage);
}
