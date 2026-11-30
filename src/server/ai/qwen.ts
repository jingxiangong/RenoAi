import "server-only";

import type { ZodType } from "zod";
import { readBoundedJson } from "@/server/http/bounded-body";
import { RepairApiError } from "@/server/http/repair-error";
import { getAnalysisAvailability } from "./config";
import { QwenUnknownOutcome, RetryablePreparationError, type QwenStage, type QwenUsage, type ProviderReceipt } from "./qwen-quota";

const DEFAULT_MODEL = "qwen3.7-flash";
const MAX_INPUT_TEXT_LENGTH = 12_000;
const MAX_PROVIDER_RESPONSE_BYTES = 200_000;
const MAX_OUTPUT_TOKENS = 1_200;

function providerError(status: number) {
  switch (status) {
    case 401:
    case 403:
    case 404:
      return new RepairApiError(502, "Live analysis is temporarily unavailable. The operation was recorded.");
    case 429:
      return new RepairApiError(429, "Qwen is limiting requests (HTTP 429). The operation was recorded.");
    default:
      return new RepairApiError(502, `Qwen rejected the repair request (HTTP ${status}).`);
  }
}

function completionEndpoint() {
  try {
    const url = new URL(process.env.QWEN_BASE_URL?.trim() || "https://dashscope-intl.aliyuncs.com/compatible-mode/v1");
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password || url.search || url.hash) {
      throw new Error("Invalid model endpoint");
    }
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/chat/completions`;
    return url;
  } catch {
    throw new RetryablePreparationError(503, "Live AI is unavailable.");
  }
}

export type QwenCallbacks = {
  beforeDispatch: () => Promise<void>;
  onUsage: (usage: QwenUsage) => void;
  onReceipt: (receipt: ProviderReceipt) => void;
};

export async function requestQwen<T>({ stage, system, input, schema, prepareImages, callbacks }: {
  stage: QwenStage;
  system: string;
  input: object;
  schema: ZodType<T>;
  prepareImages?: () => Promise<string[]>;
  callbacks: QwenCallbacks;
}): Promise<T> {
  const apiKey = process.env.QWEN_API_KEY?.trim();
  const availability = getAnalysisAvailability();
  if (!apiKey || availability.mode !== "live" || !availability.available) {
    throw new RetryablePreparationError(503, "Live AI is unavailable.");
  }
  const endpoint = completionEndpoint();
  const defaultModel = process.env.QWEN_MODEL?.trim() || DEFAULT_MODEL;
  const model = stage === "repair" ? process.env.QWEN_REPAIR_MODEL?.trim() || defaultModel : defaultModel;
  const promptInput = JSON.stringify(input);
  if (promptInput.length > MAX_INPUT_TEXT_LENGTH) {
    throw new RepairApiError(400, "The repair brief is too long. Shorten the details and try again.");
  }

  const images = prepareImages ? await prepareImages() : [];
  const body = JSON.stringify({
    model,
    max_tokens: MAX_OUTPUT_TOKENS,
    temperature: 0.1,
    response_format: { type: "json_object" },
    ...(model === DEFAULT_MODEL ? { enable_thinking: false } : {}),
    messages: [
      { role: "system", content: `${system}\nReturn one valid JSON object. No markdown fences.` },
      {
        role: "user",
        content: images.length ? [
          { type: "text", text: promptInput },
          ...images.map((url) => ({ type: "image_url", image_url: { url } })),
        ] : promptInput,
      },
    ],
  });
  await callbacks.beforeDispatch();
  const signal = AbortSignal.timeout(30_000);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      signal,
      body,
    });
  } catch {
    throw new QwenUnknownOutcome();
  }
  callbacks.onReceipt({ httpStatus: response.status });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    if (response.status >= 500 || response.status === 408) throw new QwenUnknownOutcome();
    throw providerError(response.status);
  }

  let choice: { message?: { content?: unknown }; finish_reason?: string } | undefined;
  try {
    const payload = await readBoundedJson(response, MAX_PROVIDER_RESPONSE_BYTES, signal) as { choices?: typeof choice[]; usage?: unknown };
    const usage = parseUsage(payload?.usage);
    if (usage) callbacks.onUsage(usage);
    choice = payload?.choices?.[0];
  } catch (error) {
    if (signal.aborted || !(error instanceof RepairApiError)) throw new QwenUnknownOutcome();
    throw new RepairApiError(502, "Qwen returned an unreadable or oversized response. The operation was recorded.");
  }

  if (choice?.finish_reason === "length") {
    throw new RepairApiError(502, "Qwen reached the response limit. The operation was recorded.");
  }
  const invalidBrief = () => new RepairApiError(502, "Qwen did not return usable repair details. The operation was recorded.");
  if (choice?.finish_reason !== "stop") throw invalidBrief();
  const content = choice.message?.content;
  if (typeof content !== "string" || !content.trim()) throw invalidBrief();
  let repair: unknown;
  try {
    repair = JSON.parse(content.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
  } catch {
    throw invalidBrief();
  }
  const output = schema.safeParse(repair);
  if (!output.success) throw invalidBrief();
  callbacks.onReceipt({ httpStatus: response.status, outputValid: true });
  return output.data;
}

function parseUsage(value: unknown): QwenUsage | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const usage: QwenUsage = {};
  for (const member of ["prompt_tokens", "completion_tokens", "total_tokens"] as const) {
    const count = (value as Record<string, unknown>)[member];
    if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) usage[member] = count;
  }
  return Object.keys(usage).length ? usage : undefined;
}
