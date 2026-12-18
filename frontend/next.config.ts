import type { NextConfig } from "next";

function getBackendConnectOrigin(): string {
  const raw = (process.env.NEXT_PUBLIC_BACKEND_URL || "").trim();
  if (!raw) return "";
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
}

function buildContentSecurityPolicy(): string {
  const isProd = process.env.NODE_ENV === "production";
  const connectSources = ["'self'", "https://*.supabase.co", "wss://*.supabase.co"];
  const backendOrigin = getBackendConnectOrigin();
  if (backendOrigin) {
    connectSources.push(backendOrigin);
  }
  if (!isProd) {
    connectSources.push("http://localhost:8000", "http://127.0.0.1:8000");
  }

  const storageFrameSources = [
    "'self'",
    "blob:",
    "https://*.supabase.co",
    "https://*.backblazeb2.com",
    "https://*.r2.cloudflarestorage.com",
    "https://*.tigris.dev",
    "https://*.amazonaws.com",
    "https://storage.googleapis.com",
    "https://*.digitaloceanspaces.com",
  ].join(" ");

  const scriptSrc = isProd
    ? "script-src 'self' 'unsafe-inline'"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval'";

  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "img-src 'self' data: blob: https:",
    `connect-src ${connectSources.join(" ")}`,
    `frame-src ${storageFrameSources}`,
    `object-src ${storageFrameSources}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  distDir: process.env.NEXT_DIST_DIR || ".next",
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains; preload",
          },
          { key: "Content-Security-Policy", value: buildContentSecurityPolicy() },
        ],
      },
    ];
  },
};

export default nextConfig;
