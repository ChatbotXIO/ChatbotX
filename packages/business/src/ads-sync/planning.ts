import type { AdvertisingNetwork } from "@chatbotx.io/database/partials"
import { advertisingInventoryRepository } from "@chatbotx.io/database/repositories"
import { distributedStore } from "@chatbotx.io/redis"
import { logger } from "../logger"
import { ADS_INVENTORY_ADAPTERS } from "./adapters"
import { type CadenceMinutes, planCadences } from "./cost-model"
import { type CredentialScope, consumerCountKeyOf } from "./credential-scope"
import { resolveSyncCredentials } from "./enabled-networks"

/**
 * How long the scanner's count of a credential's syncing workspaces is read.
 * The scanner refreshes it every minute; the margin covers a missed run.
 */
const CONSUMER_COUNT_TTL_SECONDS = 3 * 60

const scopeKeyOf = (scope: CredentialScope): string =>
  `${scope.network}:${scope.credentialId}`

type InventoryAccount = Awaited<
  ReturnType<typeof advertisingInventoryRepository.listAccounts>
>[number]

/** Who fills a missing count: one process per network at a time, released when done (or expiring). */
const FILL_LOCK_TTL_SECONDS = 30
/** How long a process that did not get the fill lock waits for the filler's count. */
const FILL_WAIT_ATTEMPTS = 10
const FILL_WAIT_INTERVAL_MS = 200

const fillLockKey = (scope: CredentialScope) =>
  `ads:sync:consumers-fill:${scopeKeyOf(scope)}`

/** The last count this process saw per credential: the answer while the shared one cannot be read. */
const lastSeenCountByScope = new Map<string, number>()

type ConsumerCountRead =
  | { kind: "hit"; count: number }
  | { kind: "miss" }
  | { kind: "unavailable" }

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

async function readConsumerCount(
  scope: CredentialScope,
): Promise<ConsumerCountRead> {
  try {
    const storedCount = await distributedStore.get<number>(
      consumerCountKeyOf(scope),
    )
    if (typeof storedCount !== "number") {
      return { kind: "miss" }
    }
    lastSeenCountByScope.set(scopeKeyOf(scope), storedCount)
    return { kind: "hit", count: storedCount }
  } catch (err) {
    logger.warn(
      { err, network: scope.network },
      "Ads sync consumer count unavailable",
    )
    return { kind: "unavailable" }
  }
}

async function storeConsumerCount(
  scope: CredentialScope,
  count: number,
): Promise<void> {
  lastSeenCountByScope.set(scopeKeyOf(scope), count)
  try {
    await distributedStore.put(
      consumerCountKeyOf(scope),
      count,
      CONSUMER_COUNT_TTL_SECONDS,
    )
  } catch (err) {
    logger.warn(
      { err, network: scope.network },
      "Ads sync consumer count could not be kept",
    )
  }
}

async function countAndStoreConsumers(scope: CredentialScope): Promise<number> {
  const count =
    await advertisingInventoryRepository.countSyncingWorkspaces(scope)
  await storeConsumerCount(scope, count)
  return count
}

/**
 * The minute scanner's ONE fleet-wide count per network, grouped by effective
 * credential (the workspaces with an active account read through one
 * credential share its budget). Planners only read it, so the aggregate runs
 * once a minute, never once per workspace.
 */
export async function refreshConsumerCounts(
  networks: readonly AdvertisingNetwork[],
): Promise<void> {
  for (const network of networks) {
    const counts =
      await advertisingInventoryRepository.countSyncingWorkspacesByCredential({
        network,
      })
    for (const { credentialId, count } of counts) {
      await storeConsumerCount({ network, credentialId }, count)
    }
  }
}

/** The fill lock's holder: reads again (another filler may have just stored it), else counts and stores; always releases. */
async function fillCountAsLockOwner(
  scope: CredentialScope,
  lockOwnerId: string,
): Promise<number> {
  try {
    const recheckedCount = await readConsumerCount(scope)
    return recheckedCount.kind === "hit"
      ? recheckedCount.count
      : await countAndStoreConsumers(scope)
  } finally {
    try {
      await distributedStore.releaseKeyIfOwner(fillLockKey(scope), lockOwnerId)
    } catch (err) {
      logger.warn(
        { err, network: scope.network },
        "Ads sync consumer count lock not released",
      )
    }
  }
}

/**
 * No count can be had right now (the filler is slow, or Redis is down) and
 * this process has never seen one: the caller retries later instead of
 * aggregating the fleet itself. A pass keeps its stored cadence; discovery is
 * retried by its queue.
 */
export class ConsumerCountPendingError extends Error {
  constructor(network: AdvertisingNetwork) {
    super(`Ads sync consumer count for ${network} is not available yet`)
    this.name = "ConsumerCountPendingError"
  }
}

/** The answer when the shared count cannot be read or filled by us: the last one this process saw, else retry later. */
function getLastSeenCountOrThrow(scope: CredentialScope): number {
  const lastSeenCount = lastSeenCountByScope.get(scopeKeyOf(scope))
  if (lastSeenCount === undefined) {
    throw new ConsumerCountPendingError(scope.network)
  }
  return lastSeenCount
}

/** A process without the fill lock: waits briefly for the filler's count, then falls back to the last one it knows. It never aggregates itself. */
async function waitForFilledCount(scope: CredentialScope): Promise<number> {
  for (let attempt = 0; attempt < FILL_WAIT_ATTEMPTS; attempt += 1) {
    await sleep(FILL_WAIT_INTERVAL_MS)
    const countRead = await readConsumerCount(scope)
    if (countRead.kind === "hit") {
      return countRead.count
    }
    if (countRead.kind === "unavailable") {
      break
    }
  }
  return getLastSeenCountOrThrow(scope)
}

/** The miss path: only the holder of the distributed fill lock aggregates; everyone else waits for it or uses a known count. */
async function fillMissingCount(scope: CredentialScope): Promise<number> {
  const lockOwnerId = crypto.randomUUID()
  let hasFillLock: boolean
  try {
    hasFillLock = await distributedStore.claimKey(
      fillLockKey(scope),
      lockOwnerId,
      FILL_LOCK_TTL_SECONDS,
    )
  } catch (err) {
    logger.warn(
      { err, network: scope.network },
      "Ads sync consumer count lock unavailable",
    )
    return getLastSeenCountOrThrow(scope)
  }
  return hasFillLock
    ? await fillCountAsLockOwner(scope, lockOwnerId)
    : await waitForFilledCount(scope)
}

/** Callers of this process waiting on the same credential share one lookup. */
const inFlightFillByScope = new Map<string, Promise<number>>()

/**
 * The current number of workspaces sharing one effective credential's budget:
 * the scanner's count. A missing count (cold start, Redis restart, a new
 * credential) is filled by ONE process per credential (an owner-tagged fill
 * lock) while the others wait for it; nobody else aggregates the fleet.
 * Without a shared count (Redis down, slow fill) the last count this process
 * saw answers, else `ConsumerCountPendingError`.
 */
async function getConsumerCount(scope: CredentialScope): Promise<number> {
  const countRead = await readConsumerCount(scope)
  if (countRead.kind === "hit") {
    return countRead.count
  }
  if (countRead.kind === "unavailable") {
    return getLastSeenCountOrThrow(scope)
  }
  const scopeKey = scopeKeyOf(scope)
  const inFlightFill = inFlightFillByScope.get(scopeKey)
  if (inFlightFill) {
    return await inFlightFill
  }
  const fill = fillMissingCount(scope).finally(() => {
    inFlightFillByScope.delete(scopeKey)
  })
  inFlightFillByScope.set(scopeKey, fill)
  return await fill
}

/**
 * The workspace's accounts that sync: active (selected, access held), on a
 * network the sync runs for, most recently USED first (report reads stamp
 * `lastReportRequestedAt`). The budget planner, not a fixed cap, decides which
 * of them get a cadence.
 */
export async function listEligibleAccounts(
  workspaceId: string,
): Promise<InventoryAccount[]> {
  const syncCredentials = await resolveSyncCredentials(workspaceId)
  return (await advertisingInventoryRepository.listAccounts({ workspaceId }))
    .filter(
      (account) =>
        account.lifecycle === "active" && syncCredentials.has(account.network),
    )
    .sort(
      (a, b) =>
        (b.lastReportRequestedAt?.getTime() ?? 0) -
          (a.lastReportRequestedAt?.getTime() ?? 0) || a.id.localeCompare(b.id),
    )
}

/**
 * Cadence per account of one network, from the budget the workspace can count
 * on NOW: its own share, capped by an even split of its effective credential
 * among the workspaces syncing through that credential at this moment.
 */
export async function planNetworkCadences(input: {
  workspaceId: string
  network: AdvertisingNetwork
  credentialId: string
  accounts: readonly InventoryAccount[]
}): Promise<Map<string, CadenceMinutes | null>> {
  const adapter = ADS_INVENTORY_ADAPTERS[input.network]
  return planCadences({
    accounts: input.accounts.map((account) => ({
      accountKey: account.id,
      lastUsedAt: account.lastReportRequestedAt?.getTime() ?? 0,
    })),
    runOperations: adapter.runOperations,
    dailyBudget: await adapter.inventoryDailyBudget(
      input.workspaceId,
      Math.max(
        1,
        await getConsumerCount({
          network: input.network,
          credentialId: input.credentialId,
        }),
      ),
    ),
  })
}

/**
 * The cadence one account gets when its next sync time is set (after each
 * pass), replanned against the CURRENT share: an allocation made while the
 * rollout was small shrinks within one cycle as workspaces join, instead of
 * holding until the next discovery. Null: it no longer fits (waits for budget).
 */
export async function getCurrentCadence(input: {
  workspaceId: string
  network: AdvertisingNetwork
  credentialId: string
  advertisingAccountId: string
}): Promise<CadenceMinutes | null> {
  const networkAccounts = (
    await listEligibleAccounts(input.workspaceId)
  ).filter((account) => account.network === input.network)
  const cadenceByAccountId = await planNetworkCadences({
    ...input,
    accounts: networkAccounts,
  })
  return cadenceByAccountId.get(input.advertisingAccountId) ?? null
}
