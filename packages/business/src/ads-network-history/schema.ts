import { z } from "zod"
import { adsLevels } from "../ads-analytics/ad-performance-report-schema"

/** Networks whose own change history we read. TikTok's change-log download is not verified against its documentation yet. */
export const networkHistoryNetworks = z.enum(["meta", "google"])
export type NetworkHistoryNetwork = z.infer<typeof networkHistoryNetworks>

/** The longest window one call may ask for, per network (Meta: the documented default of one week; Google: its 30 days). */
export const NETWORK_HISTORY_MAX_WINDOW_DAYS = {
  meta: 7,
  google: 30,
} as const satisfies Record<NetworkHistoryNetwork, number>

export const MAX_NETWORK_CHANGES_PER_PAGE = 100

export const networkChangeKinds = z.enum([
  "created",
  "deleted",
  "status",
  "budget",
  "name",
  "schedule",
  "bid",
  "targeting",
  "creative",
  "reviewApproved",
  "reviewDeclined",
  "account",
  "billing",
  "audience",
  "other",
])
export type NetworkChangeKind = z.infer<typeof networkChangeKinds>

export const networkToolKinds = z.enum([
  "web",
  "api",
  "mobile",
  "script",
  "rule",
  "bulk",
  "recommendation",
  "other",
])
export type NetworkToolKind = z.infer<typeof networkToolKinds>

export const listNetworkChangesInputSchema = z.object({
  network: networkHistoryNetworks.describe(
    "The ad network to read. `meta` and `google` today; TikTok's change log is not supported yet.",
  ),
  adAccountId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe(
      "The ad account (Meta `act_<id>`, from `ads.listReportingAdAccounts`). Required for Meta. Google reads the workspace's one connected account; when given, it must be that account.",
    ),
  level: adsLevels.optional().describe("Only changes at this level."),
  objectId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .optional()
    .describe(
      "Only changes of this object (the network's own id, as `ads.updateEntityStatus` takes it).",
    ),
  from: z.iso
    .datetime()
    .optional()
    .describe(
      "Start of the window (default: 7 days before `to`). Meta allows 7 days at most, Google 30 days and not older than 30 days ago.",
    ),
  to: z.iso
    .datetime()
    .optional()
    .describe("End of the window, exclusive (default: now)."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_NETWORK_CHANGES_PER_PAGE)
    .default(50)
    .describe(
      "Entries per page, at most 100 (a page may be longer by the entries that share its last second).",
    ),
  cursor: z
    .string()
    .max(256)
    .optional()
    .describe(
      "`nextCursor` of the previous page. Send the same filters and window again.",
    ),
})
export type ListNetworkChangesInput = z.infer<
  typeof listNetworkChangesInputSchema
>

export const networkChangeSchema = z.object({
  eventKey: z
    .string()
    .describe(
      "Our key for the event, stable across calls. Google: the `change_event` resource name (the network's own identity). Meta sends no event id: a hash of what it sent, so two events identical to the second are one.",
    ),
  occurredAt: z.iso.datetime(),
  network: networkHistoryNetworks,
  adAccountId: z.string(),
  level: adsLevels
    .nullable()
    .describe(
      "The level of the object the change belongs to; null for an account-level event. A change of a budget, or of targeting, belongs to the campaign or ad set that owns it.",
    ),
  objectId: z.string().nullable(),
  objectName: z.string().nullable(),
  kinds: z
    .array(networkChangeKinds)
    .min(1)
    .describe(
      "What kind of change, in our words (one event may change several things). `other` is a change we have no label for: see `vendorType`.",
    ),
  vendorType: z
    .string()
    .nullable()
    .describe(
      "The network's own name of the event (Meta `event_type`, Google `change_resource_type` and operation). For a tooltip or support, never a label.",
    ),
  tool: z.object({
    kind: networkToolKinds,
    name: z
      .string()
      .nullable()
      .describe("The application Meta names; null for Google."),
  }),
  actor: z
    .object({ name: z.string().nullable() })
    .nullable()
    .describe(
      "Who made the change (Meta's person name, Google's email). Null when the caller may not see people (`peopleHidden`) or the network did not say.",
    ),
  origin: z
    .literal("unknown")
    .describe(
      "Reported by the network: whether this product made it is not known. Never claimed from `possibleRelatedChangeIds`.",
    ),
  possibleRelatedChangeIds: z
    .array(z.string())
    .describe(
      "Ids of our own changes (`ads.listChanges`) to the same object, of the same kind, made within minutes: this event MAY be the one we sent. A hint only: both records stay, and another person or tool may have made it.",
    ),
})
export type NetworkChange = z.infer<typeof networkChangeSchema>

export const networkFailureReasons = z.enum([
  "notConnected",
  "reconnectRequired",
  "permissionMissing",
  "throttled",
  "providerUnavailable",
])
export type NetworkFailureReason = z.infer<typeof networkFailureReasons>

export const networkCoverageSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("complete") }),
  z.object({
    state: z.literal("partial"),
    reason: z.literal("tooManyChanges"),
  }),
  z.object({
    state: z.literal("unavailable"),
    reason: networkFailureReasons,
    retryAfterSeconds: z.number().int().nonnegative().optional(),
  }),
])
export type NetworkCoverage = z.infer<typeof networkCoverageSchema>

export const listNetworkChangesOutputSchema = z.object({
  events: z
    .array(networkChangeSchema)
    .describe("What the network reports, newest first."),
  coverage: networkCoverageSchema.describe(
    "`complete`: this page holds every change the network reports for what was asked. `partial`: a second held more changes than one call can read, so some of them are missing. `unavailable`: the network could not be read (`reason`); nothing was guessed.",
  ),
  peopleHidden: z
    .boolean()
    .describe(
      "True when names and emails were removed: only an `adsAdmin` token or a workspace admin sees them.",
    ),
  nextCursor: z
    .string()
    .nullable()
    .describe(
      "Pass it as `cursor` (with the same filters) for the next, older page; the window is frozen in it. Null on the last page.",
    ),
})
export type ListNetworkChangesOutput = z.infer<
  typeof listNetworkChangesOutputSchema
>
