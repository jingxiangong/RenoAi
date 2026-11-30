import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { storageProjectUrl } from "../storage/project-url";

export function securePageResponse(request: NextRequest) {
  const nonce = randomBytes(16).toString("base64");
  const dev = process.env.NODE_ENV === "development";
  const origin = storageProjectUrl()?.origin;
  const storage = origin ? ` ${origin}` : "";
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' blob: data: https://*.googleusercontent.com${storage}`,
    `connect-src 'self'${storage}${dev ? " ws: wss:" : ""}`,
    `media-src 'self' blob:${storage}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self' https://accounts.google.com",
    "frame-ancestors 'none'",
    "frame-src 'none'",
  ].join("; ");

  // Next.js applies the request policy's nonce to its framework and page scripts.
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
