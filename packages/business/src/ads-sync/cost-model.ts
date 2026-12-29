/**
 * Cost model of the ad sync (plan `ads-stage-2-sync-alerts-plan.md` §4.4). Pure:
 * numbers and the cadence planner, no I/O. Every figure is an operation of the
 * network's own budget; the admission layer (`admission.ts`) spends them.
 *
 * Job classes and what each may fill of a budget. Interactive reads (a person
 * waiting) may use everything; background classes stop earlier, so the rest
 * stays reserved. Uploads (Google conversions) are never charged here: the
 * Google cap (`google-read-quota.ts`) is already 80% of what Google grants.
 */
export const BULK_JOB_CLASSES = [
  "inventory",
  "correction",
  "insights",
  "accelerated",
  "backfill",
] as const
export type BulkJobClass = (typeof BULK_JOB_CLASSES)[number]

/** The share of a budget a class may fill; higher classes win when the budget runs short. */
export const CEILING_SHARE_BY_CLASS: Readonly<Record<BulkJobClass, number>> = {
  inventory: 0.5,
  correction: 0.45,
  insights: 0.4,
  accelerated: 0.35,
  backfill: 0.25,
}

/**
 * Operations ONE inventory run of an average account costs (the 561-entity
 * account of Phase 2a, one page per edge). Every page, retry and probe is
 * charged, so `retryAllowance` is added to the budget a run reserves.
 *
 * - Google: customer + campaign + ad_group + ad_group_ad = 4 SearchStream
 *   operations (one each however many rows stream).
 * - Meta: account fields + campaigns + adsets + ads = 4 Graph calls (499 rows
 *   a page, `ADS_PAGE_LIMIT`).
 * - TikTok: advertiser info + campaigns + ad groups + ads + Smart+ ad enrichment
 *   = 5 calls (1,000 rows a page).
 */
export const INVENTORY_RUN_OPERATIONS: Readonly<
  Record<"google" | "meta" | "tiktok", number>
> = { google: 4, meta: 4, tiktok: 5 }

export const RETRY_ALLOWANCE = 0.1

/** Operations of one run that reads `extraPages` more pages than the average account. */
export const countInventoryRunOperations = (
  network: "google" | "meta" | "tiktok",
  extraPages = 0,
): number => INVENTORY_RUN_OPERATIONS[network] + Math.max(0, extraPages)

/**
 * The budget of each network's bulk reads, as operations per window.
 * - Google: the daily cap by access level lives in `google-read-quota.ts`
 *   (Basic 12,000 per credential, 1,200 per workspace); not repeated here.
 * - Meta: its limits are dynamic per ad account and business use case (the
 *   throttle gate reacts to them); this is OUR pacing ceiling, a product
 *   target, not a vendor figure. Meta's rate-limit page names a lower figure
 *   for the Development tier (300 an hour per ad account): docs only, not
 *   checked on a real account.
 * - TikTok: Basic level 10 a second and 600 a minute per app and endpoint
 *   (docs only, not checked on a real account); the ceiling counts every
 *   endpoint together, which is stricter than the vendor.
 */
export const PER_WINDOW_BUDGETS = {
  meta: { windowSeconds: 60 * 60, credentialOperations: 3000 },
  tiktok: { windowSeconds: 60, credentialOperations: 600 },
} as const

/**
 * The pace lead status signals are handed to a network (class `signal`): operations per window
 * and credential. Uploads are not charged to the read budgets above: Google's upload quota is its
 * own, so this is a separate counter. Our own pacing ceiling (a product target, not a vendor
 * figure); the network's answers to a real upload (429, throttling) are handled where it is sent.
 */
export const SIGNAL_BUDGET = {
  windowSeconds: 60,
  credentialOperations: 120,
} as const

/** One workspace's share of a credential's windowed budget (fairness; Google keeps its own 10%). */
export const WORKSPACE_BUDGET_SHARE = 0.25

/** Cadences an account can be given, in minutes; the planner picks per account. */
export const CADENCE_MINUTES = [60, 180, 360, 1440] as const
export type CadenceMinutes = (typeof CADENCE_MINUTES)[number]

const MINUTES_PER_DAY = 1440

/** Operations per day of an account run every `cadence` minutes. */
export const countDailyOperations = (
  runOperations: number,
  cadenceMinutes: number,
): number =>
  Math.ceil(
    (MINUTES_PER_DAY / cadenceMinutes) * runOperations * (1 + RETRY_ALLOWANCE),
  )

/**
 * What one workspace may plan against: its own share, and no more than an even
 * split of what is left of the CREDENTIAL's inventory budget among the
 * workspaces that sync on it (the credential's counter is shared by the whole
 * fleet: planning only against a per-workspace share makes every workspace
 * ask for the same pool at once).
 */
export function fairInventoryDailyBudget(input: {
  workspaceBudget: number
  credentialBudget: number
  activeWorkspaceCount: number
}): number {
  return Math.min(
    input.workspaceBudget,
    Math.floor(
      input.credentialBudget / Math.max(1, input.activeWorkspaceCount),
    ),
  )
}

/** What a windowed network (our own counter per window) lets the `inventory` class use per day: `[workspace share, whole credential]`. */
export function perWindowInventoryBudgets(
  budget: {
    windowSeconds: number
    credentialOperations: number
  },
  jobClass: BulkJobClass = "inventory",
): { workspaceBudget: number; credentialBudget: number } {
  const windowsPerDay = 86_400 / budget.windowSeconds
  const credentialBudget = Math.floor(
    budget.credentialOperations *
      windowsPerDay *
      CEILING_SHARE_BY_CLASS[jobClass],
  )
  return {
    workspaceBudget: Math.floor(credentialBudget * WORKSPACE_BUDGET_SHARE),
    credentialBudget,
  }
}

/**
 * Same for a network with a daily cap shared by workspaces (`workspaceShare`
 * of it each); both null when the network has no cap.
 */
export function sharedCapInventoryBudgets(input: {
  dailyCap: number | null
  workspaceShare: number
  jobClass?: BulkJobClass
  /** The part of the cap another class owns (the accelerator's slice): not planned for this class. */
  reservedShare?: number
}): { workspaceBudget: number; credentialBudget: number } | null {
  if (input.dailyCap === null) {
    return null
  }
  const credentialBudget = Math.floor(
    input.dailyCap *
      (CEILING_SHARE_BY_CLASS[input.jobClass ?? "inventory"] -
        (input.reservedShare ?? 0)),
  )
  return {
    workspaceBudget: Math.floor(credentialBudget * input.workspaceShare),
    credentialBudget,
  }
}

export type CadenceCandidate = {
  accountKey: string
  /** Last time the account was used (a report read, a delivery), epoch ms; more recent wins the faster cadence. */
  lastUsedAt: number
}

/**
 * One thing to schedule at a cadence: an account's inventory, or one of its
 * insight products. `tiers` run fastest to slowest; the slowest is the floor.
 * A line the budget cannot fit even at its floor waits (`null`).
 */
export type CadenceLine = {
  id: string
  /** Last time the account was used, epoch ms. */
  lastUsedAt: number
  tiers: readonly number[]
  /** Operations a day at this cadence, retries included. */
  costPerDay(cadenceMinutes: number): number
  /** An optional line is funded only after every required line has its floor (e.g. hourly numbers after the daily ones). */
  isOptional?: boolean
}

/**
 * Cadence per line, chosen from the budget that can be afforded: every
 * required line first gets its slowest tier, then the optional ones, in
 * order of recency of use; then lines are upgraded one tier at a time, most
 * recently used first, while the budget allows. `null` budget (unlimited)
 * gives everyone the fastest tier. A line that does not fit gets `null`.
 */
export function planCadenceLines(input: {
  lines: readonly CadenceLine[]
  dailyBudget: number | null
}): Map<string, number | null> {
  const cadenceByLineId = new Map<string, number | null>()
  const linesByRecency = [...input.lines].sort(
    (a, b) => b.lastUsedAt - a.lastUsedAt || a.id.localeCompare(b.id),
  )
  if (input.dailyBudget === null) {
    for (const line of linesByRecency) {
      cadenceByLineId.set(line.id, line.tiers[0] ?? null)
    }
    return cadenceByLineId
  }
  let remainingBudget = input.dailyBudget
  const floorOrder = [
    ...linesByRecency.filter((line) => !line.isOptional),
    ...linesByRecency.filter((line) => line.isOptional),
  ]
  for (const line of floorOrder) {
    const floorTier = line.tiers.at(-1)
    const floorCost =
      floorTier === undefined ? null : line.costPerDay(floorTier)
    if (
      floorTier !== undefined &&
      floorCost !== null &&
      remainingBudget >= floorCost
    ) {
      cadenceByLineId.set(line.id, floorTier)
      remainingBudget -= floorCost
    } else {
      cadenceByLineId.set(line.id, null)
    }
  }
  for (const line of linesByRecency) {
    let currentTier = cadenceByLineId.get(line.id) ?? null
    while (currentTier !== null) {
      const fasterTier = line.tiers[line.tiers.indexOf(currentTier) - 1]
      if (fasterTier === undefined) {
        break
      }
      const upgradeCost =
        line.costPerDay(fasterTier) - line.costPerDay(currentTier)
      if (upgradeCost > remainingBudget) {
        break
      }
      remainingBudget -= upgradeCost
      currentTier = fasterTier
      cadenceByLineId.set(line.id, currentTier)
    }
  }
  return cadenceByLineId
}

/**
 * Inventory cadence per account: one line per account, tiers hourly to daily
 * (the daily floor is always affordable when the budget holds the accounts).
 */
export function planCadences(input: {
  accounts: readonly CadenceCandidate[]
  runOperations: number
  dailyBudget: number | null
}): Map<string, number | null> {
  return planCadenceLines({
    dailyBudget: input.dailyBudget,
    lines: input.accounts.map((account) => ({
      id: account.accountKey,
      lastUsedAt: account.lastUsedAt,
      tiers: CADENCE_MINUTES,
      costPerDay: (cadenceMinutes) =>
        countDailyOperations(input.runOperations, cadenceMinutes),
    })),
  })
}

// ── Insights (plan §5 PR 3) ────────────────────────────────────────────────

/** Daily numbers: the floor is a weekly run (each run then re-reads the whole correction window). Hourly numbers: hourly to daily. */
export const DAILY_INSIGHT_CADENCE_TIERS = [
  60, 180, 360, 1440, 4320, 10_080,
] as const
export const HOURLY_INSIGHT_CADENCE_TIERS = [60, 180, 360, 1440] as const

/**
 * Operations of ONE read of the average account (561 ads, 13,464 hourly rows
 * a day), every page charged:
 * - `recent`: the last 3 days of daily rows (Meta 1,683 rows / 499 a page,
 *   Google one SearchStream, TikTok 1,000 rows a page);
 * - `correction`: the whole correction window of daily rows (Meta 28 days,
 *   Google 30, TikTok 28);
 * - `hourly`: yesterday and today of hourly rows (Meta 26,928 rows / 499,
 *   Google one SearchStream per 3 days at ad group level, TikTok one report
 *   per day, 1,000 rows a page).
 */
export const INSIGHT_RUN_OPERATIONS = {
  recent: { meta: 4, google: 1, tiktok: 2 },
  correction: { meta: 32, google: 3, tiktok: 17 },
  hourly: { meta: 54, google: 1, tiktok: 28 },
} as const satisfies Record<
  "recent" | "correction" | "hourly",
  Record<"meta" | "google" | "tiktok", number>
>

/** Operations a day of a daily-numbers line. From a daily cadence on, every run is a correction-sized read; faster, a run is a recent read and one correction a day is added. */
export function countDailyInsightOperations(
  network: "meta" | "google" | "tiktok",
  cadenceMinutes: number,
): number {
  const { recent, correction } = INSIGHT_RUN_OPERATIONS
  const runsPerDay = MINUTES_PER_DAY / cadenceMinutes
  const operations =
    cadenceMinutes >= MINUTES_PER_DAY
      ? runsPerDay * correction[network]
      : runsPerDay * recent[network] + correction[network]
  return Math.ceil(operations * (1 + RETRY_ALLOWANCE))
}

export const countDailyHourlyInsightOperations = (
  network: "meta" | "google" | "tiktok",
  cadenceMinutes: number,
): number =>
  Math.ceil(
    (MINUTES_PER_DAY / cadenceMinutes) *
      INSIGHT_RUN_OPERATIONS.hourly[network] *
      (1 + RETRY_ALLOWANCE),
  )

/** Deterministic jitter (0..25% of the cadence) so accounts of one cadence do not all start together. */
export function getJitterMinutes(
  accountKey: string,
  cadenceMinutes: number,
): number {
  let hash = 0
  for (const character of accountKey) {
    hash = (hash * 31 + character.charCodeAt(0)) % 2_147_483_647
  }
  return hash % Math.max(1, Math.floor(cadenceMinutes / 4))
}
