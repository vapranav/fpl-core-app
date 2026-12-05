import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "resources.premierleague.com" },
      // official kit images for the formation view
      {
        protocol: "https",
        hostname: "fantasy.premierleague.com",
        pathname: "/dist/img/shirts/**",
      },
    ],
    // player photos/badges are keyed by code; a new photo means a new URL,
    // so long edge caching is safe regardless of upstream cache headers
    minimumCacheTTL: 2592000, // 30 days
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
