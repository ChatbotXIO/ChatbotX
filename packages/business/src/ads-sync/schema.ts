import {
  advertisingAccountLifecycles,
  advertisingEntityStatuses,
  advertisingNetworks,
  advertisingSyncErrorCategories,
  advertisingSyncJobStatuses,
  advertisingSyncWaitReasons,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

export const syncHealthStates = z.enum([
  "ok",
  "syncing",
  "delayed",
  "failing",
  "waiting",
  "notSynced",
  "incomplete",
])
export type SyncHealthState = z.infer<typeof syncHealthStates>

export const syncAdAccountInputSchema = z.object({
  network: advertisingNetworks.describe(
    "The ad network of the account: `meta`, `google` or `tiktok`.",
  ),
  adAccountId: z
    .string()
    .min(1)
    .describe(
      "The network's account id: Meta `act_...` (as in `ads.listReportingAdAccounts`), the Google customer id or the TikTok advertiser id.",
    ),
})

export const syncJobSchema = z.object({
  id: z.string(),
  status: z.enum(advertisingSyncJobStatuses.options),
  network: advertisingNetworks,
  adAccountId: z.string(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  errorCategory: z.enum(advertisingSyncErrorCategories.options).nullable(),
  objectCount: z
    .number()
    .nullable()
    .describe("Campaigns, ad sets and ads the pass saw; null until it ends."),
})
export type SyncJob = z.infer<typeof syncJobSchema>

export const syncJobIdInputSchema = z.object({
  jobId: z.string().min(1).describe("The `id` `ads.syncAdAccount` returned."),
})

/** The health of one kind of pass beside the inventory's (same states and fields as the account's own). */
export const syncInsightsHealthSchema = z.object({
  health: syncHealthStates,
  lastSyncedAt: z.string().nullable(),
  nextSyncAt: z.string().nullable(),
  cadenceMinutes: z.number().nullable(),
  lastErrorCategory: z.enum(advertisingSyncErrorCategories.options).nullable(),
})

export const syncHealthAccountSchema = z.object({
  network: advertisingNetworks,
  adAccountId: z.string(),
  name: z.string().nullable(),
  lifecycle: z.enum(advertisingAccountLifecycles.options),
  status: z.enum(advertisingEntityStatuses.options),
  health: syncHealthStates,
  pending: z
    .boolean()
    .describe(
      "A sync of the account is queued or running now, or a requested job still waits for one (a pass the request budget postponed): read the health again until this is false.",
    ),
  lastSyncedAt: z.string().nullable(),
  nextSyncAt: z.string().nullable(),
  cadenceMinutes: z.number().nullable(),
  lastErrorCategory: z.enum(advertisingSyncErrorCategories.options).nullable(),
  insights: syncInsightsHealthSchema
    .nullable()
    .describe(
      "The account's stored daily numbers (the reports' spend, impressions and results): its own schedule, separate from the campaign, ad set and ad listing above. A report served from them says `insights.isDelayed` when this is late. Null before the account has a daily numbers schedule.",
    ),
  lastObjectCount: z
    .number()
    .nullable()
    .describe(
      "Campaigns, ad sets and ads the last pass that read the account saw (a cut listing counts what it read; a failed pass keeps the previous number); null before the first.",
    ),
  passStatus: z
    .enum(["idle", "queued", "running", "postponed"])
    .describe(
      "Where the account's next pass is: `queued` waits for a worker, `running` reads now, `postponed` was asked for but a closed gate (`waitReason`) moved it to `nextSyncAt`, `idle` waits for its schedule.",
    ),
  waitReason: z
    .enum(advertisingSyncWaitReasons.options)
    .nullable()
    .describe(
      "Why the account waits instead of syncing: `budget` (the network's request budget has no room for it now; it syncs once there is), `providerThrottled` (the network asked us to slow down) or `storeUnavailable` (our budget store is unreachable, every bulk sync pauses). Null when nothing holds it back.",
    ),
  nextAllowedSyncAt: z
    .string()
    .nullable()
    .describe(
      "When `ads.syncAdAccount` accepts this account again after the last manual request (the cooldown); null when it does now.",
    ),
  lastAttemptAt: z
    .string()
    .nullable()
    .describe("When a pass last started reading the account."),
  lastHeartbeatAt: z
    .string()
    .nullable()
    .describe(
      "The running pass's last sign of life; older than 10 minutes reads as `delayed`.",
    ),
})

export const syncNetworkStatuses = z.enum(["on", "switchedOff", "noCredential"])

export const discoveryHealthSchema = z.object({
  status: z
    .enum(["notStarted", "discovering", "ok", "failed"])
    .describe(
      "The last account listing of the network: `notStarted` (none yet), `discovering` (queued or running now), `ok`, or `failed` (`lastErrorCategory` says why; it is tried again at `nextAttemptAt`).",
    ),
  lastAttemptAt: z.string().nullable(),
  lastCompletedAt: z.string().nullable(),
  lastErrorCategory: z.enum(advertisingSyncErrorCategories.options).nullable(),
  waitReason: z
    .enum(advertisingSyncWaitReasons.options)
    .nullable()
    .describe(
      "A postponed listing (`lastErrorCategory: throttled`): whose gate closed, as `accounts[].waitReason`.",
    ),
  nextAttemptAt: z.string().nullable(),
})

export const syncHealthNetworkSchema = z.object({
  network: advertisingNetworks,
  syncStatus: syncNetworkStatuses.describe(
    "`on`, `switchedOff` (the platform switched the ad sync off) or `noCredential` (no network credential is configured for this workspace, neither its own nor the platform's).",
  ),
  discovery: discoveryHealthSchema,
  accountsTruncated: z
    .boolean()
    .describe(
      "True when the network has more accounts than `accountsPerNetwork`: only the first are in `accounts` (active ones first, recently used first). Read every account of the network, a page at a time, with `ads.listSyncHealthAccounts`.",
    ),
})

export const syncHealthInputSchema = z.object({
  accountsPerNetwork: z.coerce
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "At most this many accounts per network in `accounts` (default 100, at most 500); `networkStatuses[].accountsTruncated` says when a network has more.",
    ),
})

export const syncHealthSchema = z.object({
  enabled: z
    .boolean()
    .describe(
      "False when no network syncs for this workspace: it resolves no network credential (its own or the platform's), or the sync is switched off.",
    ),
  networks: z
    .array(advertisingNetworks)
    .describe(
      "The networks this workspace syncs: those it resolves a credential for (its own or the platform's).",
    ),
  networkStatuses: z
    .array(syncHealthNetworkSchema)
    .describe(
      "Every network, synced or not, with why and its account listing.",
    ),
  nextAllowedRediscoveryAt: z
    .string()
    .nullable()
    .describe(
      "When `ads.rediscoverAdAccounts` accepts a request again (the cooldown); null when it does now.",
    ),
  accounts: z.array(syncHealthAccountSchema),
})

/** Pages of `ads.listSyncHealthAccounts`: `getSyncHealth`'s default cap, and its most. */
export const DEFAULT_HEALTH_ACCOUNTS_PAGE_SIZE = 100
const MAX_HEALTH_ACCOUNTS_PAGE_SIZE = 500

export const syncHealthAccountsInputSchema = z.object({
  network: advertisingNetworks.describe("The network whose accounts to list."),
  cursor: z
    .string()
    .regex(/^\d+$/)
    .optional()
    .describe(
      "The `nextCursor` of the previous page; leave it out for the first page.",
    ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_HEALTH_ACCOUNTS_PAGE_SIZE)
    .optional()
    .describe(
      `Accounts per page (default ${DEFAULT_HEALTH_ACCOUNTS_PAGE_SIZE}, at most ${MAX_HEALTH_ACCOUNTS_PAGE_SIZE}).`,
    ),
})

export const syncHealthAccountsSchema = z.object({
  accounts: z.array(syncHealthAccountSchema),
  nextCursor: z
    .string()
    .nullable()
    .describe(
      "Pass it as `cursor` to read the next page; null on the last page.",
    ),
})
export type SyncHealthAccountsPage = z.infer<typeof syncHealthAccountsSchema>

export const rediscoverAdAccountsResultSchema = z.object({
  status: z
    .literal("queued")
    .describe(
      "The listing is queued: a worker picks it up within a minute or two and plans the sync again. Read `ads.getSyncHealth` (`networkStatuses[].discovery`) to follow it.",
    ),
  nextAllowedRediscoveryAt: z.string(),
})
export type RediscoverAdAccountsResult = z.infer<
  typeof rediscoverAdAccountsResultSchema
>
export type SyncHealth = z.infer<typeof syncHealthSchema>
