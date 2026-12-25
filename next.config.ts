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
    "frame-src https://challenges.cloudflare.com https://*.protect.clerk.com",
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

const nextConfig: NextConfig = {
  headers: async () => [{ source: "/(.*)", headers: browserHeaders() }],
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
