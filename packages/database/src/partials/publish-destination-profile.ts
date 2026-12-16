export const publishDestinationProfileStatuses = [
  "building",
  "ready",
  "thin",
  "failed",
] as const
export type PublishDestinationProfileStatus =
  (typeof publishDestinationProfileStatuses)[number]

/**
 * What a reader is told: the stored statuses plus `notRead`, a destination that
 * has no profile row at all (never read, never edited by hand). Never stored.
 */
export const pageProfileStatuses = [
  ...publishDestinationProfileStatuses,
  "notRead",
] as const
export type PageProfileStatus = (typeof pageProfileStatuses)[number]

/** How reading the channel's own facts went (not whether the profile is usable). */
export const publishDestinationProfileFactsStatuses = [
  "ok",
  "noPermission",
  "unsupported",
] as const
export type PublishDestinationProfileFactsStatus =
  (typeof publishDestinationProfileFactsStatuses)[number]

export const PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTIONS = 20
export const PUBLISH_DESTINATION_PROFILE_MAX_INSTRUCTION_LENGTH = 120

/** Where the AI read a profile value: the page's own facts, its posts, the comments on them, its products. */
export const pageProfileSourceNames = [
  "facts",
  "posts",
  "comments",
  "products",
] as const
export type PageProfileSourceName = (typeof pageProfileSourceNames)[number]

/**
 * A seller's "Read the page again" is refused (429 `pageProfileRebuildTooSoon`)
 * while the profile was built less than this long ago: every rebuild is a paid
 * model call, and a completed job frees its id at once.
 */
export const PAGE_PROFILE_REBUILD_COOLDOWN_MS = 10 * 60_000

export type PageProfileField = {
  value: string
  sources: PageProfileSourceName[]
  editedByUser: boolean
}

export type PageProfileData = {
  sells: PageProfileField
  voice: PageProfileField
  contact: PageProfileField
  commonQuestions: { value: string[]; sources: PageProfileSourceName[] }
  language: string | null
  /**
   * The languages the page's posts are written in, as names, most used first
   * (at most {@link PAGE_PROFILE_MAX_LANGUAGES}); `language` is the first.
   */
  languages: string[]
}

/** Most languages a page profile lists (the post language chips offer them). */
export const PAGE_PROFILE_MAX_LANGUAGES = 5

/**
 * What a reader (the screen, `getPageProfile`, `getStatus`) is told about a
 * stored profile. A row never built (`builtAt: null`: none, a seller's edit, or
 * a failed first build, whose `status` is only a placeholder) is `building`
 * (unless that first build `failed`); no row at all is `notRead`: nothing was
 * asked for, a read starts only on an AI action or the seller's button. Only a
 * built profile reports its own `ready` or `thin`.
 */
export const pageProfileStatusOf = (
  profile: {
    builtAt: Date | null
    status: PublishDestinationProfileStatus
  } | null,
): PageProfileStatus => {
  if (!profile) {
    return "notRead"
  }
  if (profile.builtAt) {
    return profile.status
  }
  return profile.status === "failed" ? "failed" : "building"
}
