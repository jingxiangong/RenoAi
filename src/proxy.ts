import { auth } from "@/auth";
import { NextResponse, type NextFetchEvent, type NextRequest } from "next/server";

const verifyPage = auth((request) => {
  if (request.auth?.googleSubject) return NextResponse.next();

  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  const loginUrl = new URL("/login", request.nextUrl.origin);
  loginUrl.searchParams.set("callbackUrl", `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.redirect(loginUrl);
});

export async function proxy(request: NextRequest, event: NextFetchEvent) {
  const response = await verifyPage(request, event);
  // A navigation begun before a login switch must not refresh the previous account's cookie.
  response?.headers.delete("Set-Cookie");
  return response;
}

export const config = {
  matcher: [
    "/home/:path*",
    "/onboarding/:path*",
    "/requests/:path*",
    "/settings/:path*",
    "/repair/:path*",
    "/api/analyse",
    "/api/clarify",
    "/api/confirm",
    "/api/problem-brief",
  ],
};
