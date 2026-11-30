import { auth } from "@/auth";
import { isProtectedPage } from "@/lib/login-callback";
import { securePageResponse } from "@/server/http/page-security";
import { NextResponse, type NextRequest } from "next/server";

const verifyPage = auth((request) => {
  if (request.auth?.googleSubject) return securePageResponse(request);

  const loginUrl = new URL("/login", request.nextUrl.origin);
  loginUrl.searchParams.set("callbackUrl", `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.redirect(loginUrl, { headers: { "Cache-Control": "private, no-store" } });
});

export async function proxy(request: NextRequest) {
  if (!isProtectedPage(request.nextUrl.pathname)) return securePageResponse(request);

  const response = await verifyPage(request, { params: Promise.resolve({}) });
  // A navigation begun before a login switch must not refresh the previous account's cookie.
  response?.headers.delete("Set-Cookie");
  return response;
}

export const config = {
  matcher: ["/", "/login", "/privacy", "/home", "/onboarding", "/settings", "/requests/:path*", "/repair/:path*"],
};
