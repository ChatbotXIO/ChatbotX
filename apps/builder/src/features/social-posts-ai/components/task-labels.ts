import type { PostAiTask } from "@chatbotx.io/database/partials"

/** Voice names are lower case ids (`nova`); show them as names. */
export const voiceLabel = (voice: string): string =>
  voice.charAt(0).toUpperCase() + voice.slice(1)

export const TASK_LABEL_KEYS = {
  image: "socialPostsAi.aiInUse.tasks.image",
  video: "socialPostsAi.aiInUse.tasks.video",
  voice: "socialPostsAi.aiInUse.tasks.voice",
  write: "socialPostsAi.aiInUse.tasks.write",
} as const satisfies Record<PostAiTask, string>

export const TASK_NEEDS_KEYS = {
  image: "socialPostsAi.aiInUse.needs.image",
  video: "socialPostsAi.aiInUse.needs.video",
  voice: "socialPostsAi.aiInUse.needs.voice",
  write: "socialPostsAi.aiInUse.needs.write",
} as const satisfies Record<PostAiTask, string>
