import { z } from "zod"

// The vocabulary is shared with the publishing rules, which are pure and live in
// `@chatbotx.io/utils`.

export {
  type SocialContentType,
  socialContentTypes,
} from "@chatbotx.io/utils/social-account"
export {
  type SocialMediaKind,
  type SocialPostBucket,
  type SocialPostCreatedVia,
  type SocialPostPartKind,
  type SocialPostPartStatus,
  type SocialPostScheduleMode,
  type SocialPostStatus,
  type SocialPostTargetStatus,
  socialMediaKinds,
  socialPostBuckets,
  socialPostCreatedVia,
  socialPostPartKinds,
  socialPostPartStatuses,
  socialPostScheduleModes,
  socialPostStatuses,
  socialPostTargetStatuses,
} from "@chatbotx.io/utils/social-post"

/** What the recurring-post materialiser decided for one slot of a series. */
export const socialPostRecurrenceOutcomes = z.enum([
  "created",
  "skipped",
  "missed",
  "excluded",
])
export type SocialPostRecurrenceOutcome = z.infer<
  typeof socialPostRecurrenceOutcomes
>

/**
 * How one run of an AI series ended. `prepared` means the post waits for a
 * person; the other four settle it (`prepareFailed`: the AI could not write it).
 * Kept apart from {@link socialPostRecurrenceOutcomes} so the copy series'
 * public outcome list does not change.
 */
export const socialPostAiRunOutcomes = z.enum([
  "prepared",
  "approved",
  "expired",
  "rejected",
  "prepareFailed",
])
export type SocialPostAiRunOutcome = z.infer<typeof socialPostAiRunOutcomes>

/** Every value the ledger column holds: the copy series' and the AI series'. */
export const socialPostLedgerOutcomes = z.enum([
  ...socialPostRecurrenceOutcomes.options,
  ...socialPostAiRunOutcomes.options,
])
export type SocialPostLedgerOutcome = z.infer<typeof socialPostLedgerOutcomes>

/** `copy`: each run clones a template post. `ai`: each run is written by AI and waits for approval. */
export const socialPostRecurrenceModes = z.enum(["copy", "ai"])
export type SocialPostRecurrenceMode = z.infer<typeof socialPostRecurrenceModes>

/** `null` on a post means an ordinary post that needs no approval. */
export const socialPostApprovalStates = z.enum([
  "pending",
  "approved",
  "rejected",
  "expired",
])
export type SocialPostApprovalState = z.infer<typeof socialPostApprovalStates>

/**
 * The one rule for "may this post be scheduled or published": an ordinary post
 * (no approval state) or an approved one. `pending`, `expired` and `rejected`
 * posts wait for a person. Every gate reads it: the schedule and publish
 * services (this function, on the locked post) and the publisher's scan and
 * claim (`publishableByApproval`, the same rule in SQL).
 */
export const approvalAllowsPublishing = (
  state: SocialPostApprovalState | null | undefined,
): boolean => state === null || state === undefined || state === "approved"

/** What a post list can be narrowed to by the files the post shows. */
export const socialPostMediaFilters = ["image", "video", "none"] as const
export type SocialPostMediaFilter = (typeof socialPostMediaFilters)[number]
