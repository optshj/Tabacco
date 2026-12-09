import posthog from "posthog-js";

// No cookies or storage: matches the "nothing is saved" concept, so no consent banner.
posthog.init(process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN!, {
  api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST,
  defaults: "2026-08-30",
  persistence: "memory",
  disable_session_recording: true, // only basic metrics were asked for
});
