import type { NextConfig } from "next";

function isPrivateSupabaseKey(key: string) {
  if (key.startsWith("sb_secret_") || key === process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) return true;
  try {
    const payload = Buffer.from(key.split(".")[1] ?? "", "base64url").toString("utf8");
    return JSON.parse(payload)?.role === "service_role";
  } catch {
    return false;
  }
}

const browserKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();
if (browserKey && isPrivateSupabaseKey(browserKey)) {
  throw new Error("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must use a publishable or anon key.");
}

const nextConfig: NextConfig = {
  poweredByHeader: false,
  images: {
    // The logo is the only raster asset rendered by next/image.
    localPatterns: [{ pathname: "/brand/renoai-mark.png", search: "" }],
    deviceSizes: [128],
    imageSizes: [32, 48, 64, 96],
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self)" },
      ],
    }];
  },
};

export default nextConfig;
