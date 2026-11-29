import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { AccountAccessError, authenticateAccount } from "@/server/account";
import { readBoundedJson } from "@/server/http/bounded-body";
import { RepairApiError } from "@/server/http/repair-error";

const MAX_AI_REQUEST_BYTES = 65_536;
const headers = { "Cache-Control": "private, no-store" };

export function repairPost<Schema extends z.ZodType>(
  schema: Schema,
  run: (input: z.output<Schema>, account: ReturnType<typeof authenticateAccount>, signal: AbortSignal) => Promise<{ state: string }>,
  fallback: string,
) {
  return async function POST(request: Request) {
    try {
      const account = authenticateAccount({ auth: await auth(), headers: request.headers });
      const input = schema.parse(await readBoundedJson(request, MAX_AI_REQUEST_BYTES));
      const result = await run(input, account, request.signal);
      return NextResponse.json(result, { status: result.state === "pending" ? 202 : 200, headers });
    } catch (error) {
      if (error instanceof RepairApiError || error instanceof AccountAccessError) {
        return NextResponse.json({ error: error.message }, { status: error.status, headers });
      }
      if (error instanceof z.ZodError) {
        return NextResponse.json({ error: "Check the repair details and try again." }, { status: 400, headers });
      }
      console.error(fallback, error instanceof Error ? error.name : "unknown error");
      return NextResponse.json({ error: fallback }, { status: 500, headers });
    }
  };
}
