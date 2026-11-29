import { handlers } from "@/auth";
import type { NextRequest } from "next/server";

export const { POST } = handlers;

export async function GET(request: NextRequest) {
  const response = await handlers.GET(request);
  if (request.nextUrl.pathname !== "/api/auth/session") return response;

  const session = new Response(response.body, response);
  session.headers.delete("Set-Cookie");
  return session;
}
