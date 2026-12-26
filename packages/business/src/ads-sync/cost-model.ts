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

/** One workspace's share of a credential's windowed budget (fairness; Google keeps its own 10%). */
export const WORKSPACE_BUDGET_SHARE = 0.25

/** Cadences an account can be given, in minutes; the planner picks per account. */
export const CADENCE_MINUTES = [60, 180, 360, 1440] as const
export type CadenceMinutes = (typeof CADENCE_MINUTES)[number]

const MINUTES_PER_DAY = 1440

/** Operations per day of an account run every `cadence` minutes. */
export const countDailyOperations = (
  runOperations: number,
  cadenceMinutes: CadenceMinutes,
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
export function perWindowInventoryBudgets(budget: {
  windowSeconds: number
  credentialOperations: number
}): { workspaceBudget: number; credentialBudget: number } {
  const windowsPerDay = 86_400 / budget.windowSeconds
  const credentialBudget = Math.floor(
    budget.credentialOperations *
      windowsPerDay *
      CEILING_SHARE_BY_CLASS.inventory,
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
  /** The part of the cap another class owns (the accelerator's slice): not planned for inventory. */
  reservedShare?: number
}): { workspaceBudget: number; credentialBudget: number } | null {
  if (input.dailyCap === null) {
    return null
  }
  const credentialBudget = Math.floor(
    input.dailyCap *
      (CEILING_SHARE_BY_CLASS.inventory - (input.reservedShare ?? 0)),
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
 * Cadence per account, chosen from the budget that can be afforded: every
 * account first gets the slowest cadence (daily, the floor that is always
 * affordable when the budget holds the account cap), then the most recently
 * used accounts are upgraded one step at a time while the budget allows.
 * Accounts that do not fit even daily get `null` (waiting, never failing).
 * `null` budget (unlimited) gives everyone the fastest cadence.
 */
export function planCadences(input: {
  accounts: readonly CadenceCandidate[]
  runOperations: number
  dailyBudget: number | null
}): Map<string, CadenceMinutes | null> {
  const { accounts, runOperations, dailyBudget } = input
  const fastestCadence = CADENCE_MINUTES[0]
  const slowestCadence: CadenceMinutes = 1440
  const cadenceByAccountKey = new Map<string, CadenceMinutes | null>()
  const accountsByRecency = [...accounts].sort(
    (a, b) =>
      b.lastUsedAt - a.lastUsedAt || a.accountKey.localeCompare(b.accountKey),
  )
  if (dailyBudget === null) {
    for (const account of accountsByRecency) {
      cadenceByAccountKey.set(account.accountKey, fastestCadence)
    }
    return cadenceByAccountKey
  }
  let remainingBudget = dailyBudget
  const slowestCadenceCost = countDailyOperations(runOperations, slowestCadence)
  for (const account of accountsByRecency) {
    if (remainingBudget >= slowestCadenceCost) {
      cadenceByAccountKey.set(account.accountKey, slowestCadence)
      remainingBudget -= slowestCadenceCost
    } else {
      cadenceByAccountKey.set(account.accountKey, null)
    }
  }
  for (const account of accountsByRecency) {
    let currentCadence = cadenceByAccountKey.get(account.accountKey) ?? null
    while (currentCadence !== null) {
      const fasterCadence =
        CADENCE_MINUTES[CADENCE_MINUTES.indexOf(currentCadence) - 1]
      if (fasterCadence === undefined) {
        break
      }
      const upgradeCost =
        countDailyOperations(runOperations, fasterCadence) -
        countDailyOperations(runOperations, currentCadence)
      if (upgradeCost > remainingBudget) {
        break
      }
      remainingBudget -= upgradeCost
      currentCadence = fasterCadence
      cadenceByAccountKey.set(account.accountKey, currentCadence)
    }
  }
  return cadenceByAccountKey
}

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
