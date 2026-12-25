import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { NextConfig } from "next";

/** Sent with every response. The policy is report-only: browsers list what it would stop in the console and stop nothing. */
function browserHeaders() {
  // A publishable key is "pk_test_" or "pk_live_" and then the app's Clerk host in base64, ending in "$".
  const encoded = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.split("_")[2] ?? "";
  const clerkHost = /^([\w.-]+)\$$/.exec(Buffer.from(encoded, "base64").toString())?.[1];
  const clerk = clerkHost ? ` https://${clerkHost}` : "";
  const dev = process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""; // hot reloading uses eval
  // Clerk's hosts: https://clerk.com/docs/guides/secure/best-practices/csp-headers (read on 2026-12-25)
  const policy = [
    "default-src 'self'",
    // Inline scripts: Next's own and the theme script in layout.tsx.
    `script-src 'self' 'unsafe-inline'${dev}${clerk} https://challenges.cloudflare.com https://*.protect.clerk.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://img.clerk.com",
    `connect-src 'self'${clerk} https://*.protect.clerk.com:*`,
    "frame-src 'self' https://challenges.cloudflare.com https://*.protect.clerk.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
  return [
    { key: "Content-Security-Policy-Report-Only", value: policy },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  ];
}

/**
 * For the page that runs Python written by a model. `sandbox` takes its origin away even when it is opened directly,
 * and code in it can only fetch the Pyodide folder. After editing that page's script, restart the server: its hash is here.
 */
function sandboxHeaders() {
  const script = /<script>([\s\S]*?)<\/script>/.exec(readFileSync("public/python-sandbox.html", "utf8"))![1];
  const pyodide = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";
  const policy = [
    "default-src 'none'",
    `script-src 'sha256-${createHash("sha256").update(script).digest("base64")}' 'wasm-unsafe-eval' ${pyodide}`,
    `connect-src ${pyodide}`,
    "worker-src blob:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'self'",
    "sandbox allow-scripts",
  ].join("; ");
  return [
    { key: "Content-Security-Policy", value: policy },
    { key: "X-Frame-Options", value: "SAMEORIGIN" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "no-referrer" },
  ];
}

const nextConfig: NextConfig = {
  headers: async () => [
    { source: "/((?!python-sandbox\\.html$).*)", headers: browserHeaders() },
    { source: "/python-sandbox.html", headers: sandboxHeaders() },
  ],
  // Build checks (git hook, CI) write elsewhere so they cannot overwrite the files a running `next dev` is serving.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'res.cloudinary.com',
        pathname: '/**',
      },
    ],
  },
};

export default nextConfig;
