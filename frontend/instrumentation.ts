import * as Sentry from "@sentry/nextjs";

export async function register() {
  // Dynamic imports are required here: NEXT_RUNTIME is only known at runtime,
  // and importing the wrong config crashes the other runtime (official
  // Next.js + Sentry pattern).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export const onRequestError = Sentry.captureRequestError;
