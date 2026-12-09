import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // exceljs is CommonJS-heavy — keep it external to the server bundle
  serverExternalPackages: ["exceljs"],
  // Type errors now FAIL the build (dev scripts are excluded from tsconfig;
  // src must stay type-clean so broken code cannot ship silently).
  typescript: {
    ignoreBuildErrors: false,
  },
  reactStrictMode: false,
  // Baseline security headers for every response. The app is same-origin only
  // (no third-party iframes), so frame-ancestors 'self' is correct.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Meeting rooms need real mic/camera capture in this same-origin app:
          // `microphone=()` (empty allowlist) blocks getUserMedia entirely, so
          // both device permissions are scoped to self.
          { key: "Permissions-Policy", value: "camera=(self), microphone=(self), display-capture=(self), geolocation=(self)" },
        ],
      },
    ];
  },
  // NOTE: Next 16.4 removed experimental.turbopackMemoryLimit. The JS heap is
  // still capped via NODE_OPTIONS in scripts/dev-watchdog.sh, which also
  // restarts the dev server automatically if it ever dies.
};

export default nextConfig;
