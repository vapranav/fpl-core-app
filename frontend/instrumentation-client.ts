import * as Sentry from "@sentry/nextjs";

// NEXT_PUBLIC_SENTRY_DSN unset = Sentry disabled (dev, previews, forks)
if (process.env.NEXT_PUBLIC_SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,

    // 100% of traces in dev, 10% in production
    tracesSampleRate: process.env.NODE_ENV === "development" ? 1.0 : 0.1,

    integrations: [
      Sentry.replayIntegration(),
      Sentry.feedbackIntegration({ colorScheme: "system" }),
    ],

    // 10% of sessions replayed, 100% of error sessions
    replaysSessionSampleRate: 0.1,
    replaysOnErrorSampleRate: 1.0,
  });
}

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
