import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: {
    // Every image is a pre-sized CDN asset (110x140 photos, 50px badges,
    // 110px shirts) — optimization adds nothing but consumes Vercel's
    // limited free-tier quota. URL-path changes (e.g. the premierleague25
    // migration) invalidate all cache keys at once and burn the quota in
    // days, leaving uncached variants to 402.
    unoptimized: true,
    remotePatterns: [
      { protocol: "https", hostname: "resources.premierleague.com" },
      // official kit images for the formation view
      {
        protocol: "https",
        hostname: "fantasy.premierleague.com",
        pathname: "/dist/img/shirts/**",
      },
    ],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default withSentryConfig(nextConfig, {
  org: "pranav-d5",
  project: "fpl-core-app-client",
  // source-map upload needs SENTRY_AUTH_TOKEN (CI/prod only); quiet locally
  silent: !process.env.CI,
});
