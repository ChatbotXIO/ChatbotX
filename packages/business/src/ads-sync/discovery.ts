import { db } from "@chatbotx.io/database/client"
import type {
  AdvertisingAuthorizationKind,
  AdvertisingNetwork,
  AdvertisingSyncErrorCategory,
} from "@chatbotx.io/database/partials"
import {
  type AdsAttentionAccountKey,
  adsAttentionGateRepository,
  adsAttentionRepository,
  advertisingDiscoveryRepository,
  advertisingInventoryRepository,
  DISCOVERY_PERIOD_MS,
  splitIntoBatches,
} from "@chatbotx.io/database/repositories"
import { recordDiscoveredAccountsAttention } from "../ads-attention/discovery-pass"
import { logger } from "../logger"
import { ADS_INVENTORY_ADAPTERS } from "./adapters"
import { getJitterMinutes } from "./cost-model"
import {
  resolveSyncCredentials,
  type SyncCredentialByNetwork,
} from "./enabled-networks"
import { ADS_INSIGHTS_ADAPTERS } from "./insights/adapters"
import { insightLineIdOf, planInsightCadences } from "./insights/planning"
import { isAdsSyncEnabled } from "./keys"
import {
  ConsumerCountPendingError,
  listEligibleAccounts,
  planNetworkCadences,
} from "./planning"
import {
  type AccountsRead,
  type ReadFailure,
  RunSupersededError,
} from "./types"

const RETRY_AFTER_FAILURE_MS = 60 * 60 * 1000
/** The fleet count is being filled (cold start, slow fill): plan again shortly, through the normal due scan. */
const RETRY_AFTER_PENDING_COUNT_MS = 60 * 1000

type AccessPath =
  Parameters<
    typeof advertisingInventoryRepository.syncAccessPaths
  >[0]["accessByAccountId"] extends ReadonlyMap<string, readonly (infer P)[]>
    ? P
    : never

type DiscoveryClaim = { workspaceId: string; token: string }

type DiscoveryTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** A listing that crashed is recorded as failed (`unknown`), so health never reads it as fine; a superseded claim writes nothing. */
async function recordCrashedDiscovery(
  claim: DiscoveryClaim,
  network: AdvertisingNetwork,
  now: Date,
): Promise<void> {
  try {
    await writeWhileClaimed(claim, [], now, (tx) =>
      advertisingDiscoveryRepository.recordNetworkOutcome(
        {
          workspaceId: claim.workspaceId,
          network,
          now,
          errorCategory: "unknown",
          waitReason: null,
        },
        tx,
      ),
    )
  } catch (err) {
    if (!(err instanceof RunSupersededError)) {
      logger.warn(
        { err, workspaceId: claim.workspaceId, network },
        "Ads discovery failure could not be recorded",
      )
    }
  }
}

/** A stored account of the workspace: its row id and natural key. */
type StoredAccount = { id: string; key: AdsAttentionAccountKey }

/**
 * Accounts one discovery transaction writes at most: it holds one advisory
 * gate per account until it commits, so a large agency is written in
 * several bounded transactions, each fenced by the claim.
 */
export const DISCOVERY_ACCOUNT_BATCH_SIZE = 200

/**
 * Runs `write` in one transaction that holds the workspace's discovery rows
 * (stopping when the claim was taken over), then the gates of the accounts
 * the write touches (at most `DISCOVERY_ACCOUNT_BATCH_SIZE`, sorted, before
 * any account row lock), and marks those accounts' health due in the same
 * transaction: an access, lifecycle or sync-state change can change their
 * sync health.
 */
async function writeWhileClaimed(
  claim: DiscoveryClaim,
  accountKeys: readonly AdsAttentionAccountKey[],
  now: Date,
  write: (tx: DiscoveryTransaction) => Promise<void>,
): Promise<void> {
  await db.transaction(async (tx) => {
    if (!(await advertisingDiscoveryRepository.lockClaimedRows(claim, tx))) {
      throw new RunSupersededError()
    }
    // The claim's lock already fenced a purge (it reads as a lost claim); the gates say it again.
    const isWorkspaceWritable =
      await adsAttentionGateRepository.lockAccountGates(accountKeys, tx)
    await write(tx)
    if (isWorkspaceWritable) {
      await adsAttentionRepository.markHealthCheckDue(accountKeys, now, tx)
    }
  })
}

/** `writeWhileClaimed` once per batch of accounts: each batch commits on its own, a superseded claim stops the next one. */
async function writeAccountBatchesWhileClaimed<TAccount>(
  claim: DiscoveryClaim,
  accounts: readonly TAccount[],
  keyOf: (account: TAccount) => AdsAttentionAccountKey,
  now: Date,
  write: (
    tx: DiscoveryTransaction,
    accountBatch: readonly TAccount[],
  ) => Promise<void>,
): Promise<void> {
  for (const accountBatch of splitIntoBatches(
    accounts,
    DISCOVERY_ACCOUNT_BATCH_SIZE,
  )) {
    await writeWhileClaimed(claim, accountBatch.map(keyOf), now, (tx) =>
      write(tx, accountBatch),
    )
  }
}

/** The workspace's stored accounts (of one network, or all), deleted ones included. */
async function listStoredAccounts(
  workspaceId: string,
  network?: AdvertisingNetwork,
): Promise<StoredAccount[]> {
  return (
    await advertisingInventoryRepository.listAccounts({
      workspaceId,
      includeDeleted: true,
    })
  )
    .filter((account) => network === undefined || account.network === network)
    .map((account) => ({
      id: account.id,
      key: {
        workspaceId,
        network: account.network,
        adAccountKey: account.accountKey,
      },
    }))
}

async function listNetworkAuthorizations(
  workspaceId: string,
  network: AdvertisingNetwork,
) {
  const accounts = (
    await advertisingInventoryRepository.listAccounts({ workspaceId })
  ).filter((account) => account.network === network)
  const accessPaths = await advertisingInventoryRepository.listAccessPaths({
    workspaceId,
    accountIds: accounts.map((account) => account.id),
  })
  const authorizationByKey = new Map<
    string,
    { kind: (typeof accessPaths)[number]["authorizationKind"]; id: string }
  >()
  for (const path of accessPaths) {
    authorizationByKey.set(
      `${path.authorizationKind}:${path.authorizationId}`,
      {
        kind: path.authorizationKind,
        id: path.authorizationId,
      },
    )
  }
  return [...authorizationByKey.values()]
}

/**
 * Ends the access the pass proved lost, batch by batch over the network's
 * stored accounts: paths of lost authorizations, paths a verified
 * authorization did not list (only after every seen path was stamped), then
 * each account's lifecycle from what is left.
 */
async function reconcileStoredAccounts(
  claim: DiscoveryClaim,
  network: AdvertisingNetwork,
  now: Date,
  outcome: {
    lostAuthorizations: readonly {
      kind: AdvertisingAuthorizationKind
      id: string
    }[]
    lostErrorCategory: AdvertisingSyncErrorCategory
    /** Set for a successful read: its generation and the authorizations it read. */
    seenPass: {
      generation: number
      verifiedAuthorizations: readonly {
        kind: AdvertisingAuthorizationKind
        id: string
      }[]
    } | null
  },
): Promise<void> {
  const { workspaceId } = claim
  const storedAccounts = await listStoredAccounts(workspaceId, network)
  await writeAccountBatchesWhileClaimed(
    claim,
    storedAccounts,
    (account) => account.key,
    now,
    async (tx, accountBatch) => {
      const advertisingAccountIds = accountBatch.map((account) => account.id)
      for (const authorization of outcome.lostAuthorizations) {
        await advertisingInventoryRepository.markAuthorizationLost(
          {
            workspaceId,
            kind: authorization.kind,
            id: authorization.id,
            errorCategory: outcome.lostErrorCategory,
            now,
            advertisingAccountIds,
          },
          tx,
        )
      }
      if (outcome.seenPass) {
        await advertisingInventoryRepository.markUnseenAccessLost(
          {
            workspaceId,
            generation: outcome.seenPass.generation,
            now,
            advertisingAccountIds,
            verifiedAuthorizations: outcome.seenPass.verifiedAuthorizations,
          },
          tx,
        )
      }
      await advertisingInventoryRepository.reconcileAccessLifecycle(
        { workspaceId, network, now, advertisingAccountIds },
        tx,
      )
    },
  )
}

/**
 * Discovery's bookkeeping, written last, once every account batch committed:
 * the network's outcome (a failure and why, or cleared) and the result per
 * authorization.
 */
async function recordDiscoveryResults(
  claim: DiscoveryClaim,
  networkOutcome: Parameters<
    typeof advertisingDiscoveryRepository.recordNetworkOutcome
  >[0],
  results: readonly Parameters<
    typeof advertisingDiscoveryRepository.recordResult
  >[0][],
): Promise<void> {
  await writeWhileClaimed(claim, [], networkOutcome.now, async (tx) => {
    await advertisingDiscoveryRepository.recordNetworkOutcome(
      networkOutcome,
      tx,
    )
    for (const result of results) {
      await advertisingDiscoveryRepository.recordResult(result, tx)
    }
  })
}

/**
 * What a failed discovery does to what we already know: nothing is deleted,
 * access paths that failed are `lost`, and the network's discovery rows say
 * the listing failed and why (a closed gate keeps whose gate it was), even
 * when the failure names no authorization.
 */
async function recordFailedDiscovery(
  claim: DiscoveryClaim,
  network: AdvertisingNetwork,
  failure: ReadFailure,
  lostAuthorizationsRead: AccountsRead["lostAuthorizations"],
  now: Date,
): Promise<void> {
  const errorCategory: AdvertisingSyncErrorCategory = failure.category
  const lostAuthorizations =
    failure.category === "notConnected"
      ? await listNetworkAuthorizations(claim.workspaceId, network)
      : lostAuthorizationsRead
  await reconcileStoredAccounts(claim, network, now, {
    lostAuthorizations,
    lostErrorCategory: errorCategory,
    seenPass: null,
  })
  await recordDiscoveryResults(
    claim,
    {
      workspaceId: claim.workspaceId,
      network,
      now,
      errorCategory,
      waitReason: failure.waitReason ?? null,
    },
    lostAuthorizations.map((authorization) => ({
      workspaceId: claim.workspaceId,
      network,
      authorizationKind: authorization.kind,
      authorizationId: authorization.id,
      generation: 0,
      now,
      errorCategory,
      isCompleted: false,
    })),
  )
}

/**
 * One network's account discovery. A failed or incomplete read changes
 * nothing about the accounts we hold, and even a COMPLETE read never deletes
 * one: an account a listing no longer shows only loses its access path
 * (`accessLost`), because losing sight of an account is not proof it is gone.
 *
 * Written in bounded, claim-fenced transactions: the listed accounts batch by
 * batch (accounts, seen paths, their attention kinds), then the stored
 * accounts batch by batch (lost paths, lifecycle), then the completion
 * bookkeeping. A run cut midway records no completion; the next run (a new
 * generation) redoes it, and nothing is marked lost before every seen path of
 * the generation was stamped.
 */
async function discoverNetwork(
  claim: DiscoveryClaim,
  network: AdvertisingNetwork,
  credentialId: string,
  now: Date,
): Promise<ReadFailure | null> {
  const { workspaceId } = claim
  const accountsRead = await ADS_INVENTORY_ADAPTERS[network].readAccounts({
    workspaceId,
    credentialId,
    jobClass: "inventory",
    heartbeat: async () => {
      if (
        !(await advertisingDiscoveryRepository.heartbeat({
          ...claim,
          now: new Date(),
        }))
      ) {
        throw new RunSupersededError()
      }
    },
  })
  if (accountsRead.failure) {
    await recordFailedDiscovery(
      claim,
      network,
      accountsRead.failure,
      accountsRead.lostAuthorizations,
      now,
    )
    return accountsRead.failure
  }
  // Lists that could not be read now leave the network failed (and retried) while what was read is written.
  const partialFailure = accountsRead.partialFailure ?? null
  try {
    await writeAccountsRead(claim, network, credentialId, accountsRead, now)
  } catch (err) {
    if (!(err instanceof StaleAuthorizationError)) {
      throw err
    }
    // The connection was replaced or removed while it was listed: its successor's listing (asked by the reconnect) or the retry decides.
    logger.info(
      { workspaceId, network },
      "Ads discovery dropped a listing of a replaced authorization",
    )
    return STALE_AUTHORIZATION_FAILURE
  }
  return partialFailure
}

/** The authorization a listing used was replaced or removed before its result was written. */
class StaleAuthorizationError extends Error {
  constructor() {
    super("Ads discovery listing of a replaced authorization")
    this.name = "StaleAuthorizationError"
  }
}

/** Nothing of a stale listing is written; the network is tried again like after a temporary failure. */
const STALE_AUTHORIZATION_FAILURE: ReadFailure = { category: "transient" }

/**
 * Writes a listing that went through (completely or partly) under the claim,
 * in bounded transactions (see `discoverNetwork`). Every transaction that
 * writes the listing first checks, through `writeConnection`, that the grant
 * it was read with is still the workspace's; a stale grant stops the write.
 */
async function writeAccountsRead(
  claim: DiscoveryClaim,
  network: AdvertisingNetwork,
  credentialId: string,
  accountsRead: AccountsRead,
  now: Date,
): Promise<void> {
  const { workspaceId } = claim
  const partialFailure = accountsRead.partialFailure ?? null
  const assertGrantCurrent = async (tx: DiscoveryTransaction) => {
    if (
      accountsRead.writeConnection &&
      !(await accountsRead.writeConnection(tx))
    ) {
      throw new StaleAuthorizationError()
    }
  }
  let generation = 0
  await writeWhileClaimed(claim, [], now, async (tx) => {
    await assertGrantCurrent(tx)
    generation =
      await advertisingInventoryRepository.getNextDiscoveryGeneration(
        { workspaceId, network },
        tx,
      )
  })
  await writeAccountBatchesWhileClaimed(
    claim,
    accountsRead.accounts,
    (account) => ({ workspaceId, network, adAccountKey: account.accountKey }),
    now,
    async (tx, accountBatch) => {
      await assertGrantCurrent(tx)
      const upsertedAccounts =
        await advertisingInventoryRepository.upsertSeenAccounts(
          {
            workspaceId,
            network,
            generation,
            now,
            credentialId,
            accounts: accountBatch.map((account) => ({
              accountKey: account.accountKey,
              name: account.name,
              currency: account.currency,
              timezone: account.timezone,
              status: account.status,
              providerStatus: account.providerStatus,
              lifecycle: account.selected ? "active" : "notSelected",
            })),
          },
          tx,
        )
      const accountIdByKey = new Map(
        upsertedAccounts.map((row) => [row.accountKey, row.id]),
      )
      const accessByAccountId = new Map<string, AccessPath[]>()
      for (const account of accountBatch) {
        const advertisingAccountId = accountIdByKey.get(account.accountKey)
        if (advertisingAccountId) {
          accessByAccountId.set(
            advertisingAccountId,
            account.access.map((path) => ({
              ...path,
              accountKey: account.accountKey,
            })),
          )
        }
      }
      await advertisingInventoryRepository.syncAccessPaths(
        { workspaceId, generation, now, accessByAccountId },
        tx,
      )
      // In the write that changed the accounts (not discovery's later finish): their account kinds.
      await recordDiscoveredAccountsAttention(tx, {
        workspaceId,
        network,
        accounts: accountBatch.map((account) => ({
          accountKey: account.accountKey,
          providerStatus: account.providerStatus,
        })),
        now,
      })
    },
  )
  await reconcileStoredAccounts(claim, network, now, {
    lostAuthorizations: accountsRead.lostAuthorizations,
    lostErrorCategory: "reconnectRequired",
    seenPass: {
      generation,
      verifiedAuthorizations: accountsRead.verifiedAuthorizations,
    },
  })
  // A complete listing clears the network's last failure; a partial one keeps why it was partial.
  await recordDiscoveryResults(
    claim,
    {
      workspaceId,
      network,
      now,
      errorCategory: partialFailure?.category ?? null,
      waitReason: partialFailure?.waitReason ?? null,
    },
    [
      ...accountsRead.verifiedAuthorizations.map((authorization) => ({
        workspaceId,
        network,
        authorizationKind: authorization.kind,
        authorizationId: authorization.id,
        generation,
        now,
        errorCategory: null,
        isCompleted: accountsRead.isComplete,
      })),
      ...accountsRead.lostAuthorizations.map((authorization) => ({
        workspaceId,
        network,
        authorizationKind: authorization.kind,
        authorizationId: authorization.id,
        generation: 0,
        now,
        errorCategory: "reconnectRequired" as const,
        isCompleted: false,
      })),
    ],
  )
}

/**
 * Plans how often each active account syncs, from the budget the workspace can
 * count on (its own share, capped by an even split of the shared credential);
 * an account the budget cannot fit gets no cadence. The first cadence only:
 * every pass replans against the current share (`getCurrentCadence`).
 */
async function planSyncStates(
  claim: DiscoveryClaim,
  syncCredentials: SyncCredentialByNetwork,
  now: Date,
): Promise<void> {
  const { workspaceId } = claim
  const eligibleAccounts = await listEligibleAccounts(workspaceId)
  for (const [network, credentialId] of syncCredentials) {
    const networkAccounts = eligibleAccounts.filter(
      (account) => account.network === network,
    )
    if (networkAccounts.length === 0) {
      continue
    }
    const cadenceByAccountId = await planNetworkCadences({
      workspaceId,
      network,
      credentialId,
      accounts: networkAccounts,
    })
    await writeAccountBatchesWhileClaimed(
      claim,
      networkAccounts,
      (account) => ({ workspaceId, network, adAccountKey: account.accountKey }),
      now,
      async (tx, accountBatch) => {
        await advertisingInventoryRepository.ensureSyncStates(
          {
            workspaceId,
            states: accountBatch.map((account) => {
              const cadenceMinutes = cadenceByAccountId.get(account.id) ?? null
              return {
                advertisingAccountId: account.id,
                cadenceMinutes,
                nextSyncAt:
                  cadenceMinutes === null
                    ? now
                    : new Date(
                        now.getTime() +
                          getJitterMinutes(account.id, cadenceMinutes) * 60_000,
                      ),
              }
            }),
          },
          tx,
        )
      },
    )
  }
  await planInsightSyncStates(claim, syncCredentials, eligibleAccounts, now)
  const keepAccountIds = eligibleAccounts.map((account) => account.id)
  await writeAccountBatchesWhileClaimed(
    claim,
    await listStoredAccounts(workspaceId),
    (account) => account.key,
    now,
    async (tx, accountBatch) => {
      await advertisingInventoryRepository.parkSyncStatesExcept(
        {
          workspaceId,
          advertisingAccountIds: accountBatch.map((account) => account.id),
          keepAccountIds,
        },
        tx,
      )
    },
  )
}

/** The insight lines (daily and hourly numbers) of every eligible account, planned against what is left of the budget after the inventory. */
async function planInsightSyncStates(
  claim: DiscoveryClaim,
  syncCredentials: SyncCredentialByNetwork,
  eligibleAccounts: Awaited<ReturnType<typeof listEligibleAccounts>>,
  now: Date,
): Promise<void> {
  const { workspaceId } = claim
  for (const [network, credentialId] of syncCredentials) {
    const networkAccounts = eligibleAccounts.filter(
      (account) => account.network === network,
    )
    if (networkAccounts.length === 0) {
      continue
    }
    const cadenceByLineId = await planInsightCadences({
      workspaceId,
      network,
      credentialId,
      accounts: networkAccounts,
    })
    for (const kind of ["insightsDaily", "insightsHourly"] as const) {
      const hasHourlyLevel = ADS_INSIGHTS_ADAPTERS[network].hourlyLevel !== null
      if (kind === "insightsHourly" && !hasHourlyLevel) {
        continue
      }
      await writeAccountBatchesWhileClaimed(
        claim,
        networkAccounts,
        (account) => ({
          workspaceId,
          network,
          adAccountKey: account.accountKey,
        }),
        now,
        async (tx, accountBatch) => {
          await advertisingInventoryRepository.ensureSyncStates(
            {
              workspaceId,
              kind,
              states: accountBatch.map((account) => {
                const cadenceMinutes =
                  cadenceByLineId.get(insightLineIdOf(account.id, kind)) ?? null
                return {
                  advertisingAccountId: account.id,
                  cadenceMinutes,
                  nextSyncAt:
                    cadenceMinutes === null
                      ? now
                      : new Date(
                          now.getTime() +
                            getJitterMinutes(account.id, cadenceMinutes) *
                              60_000,
                        ),
                }
              }),
            },
            tx,
          )
        },
      )
    }
  }
}

/** A postponed listing (a closed gate) is tried again when the gate says, at least a minute and at most an hour later. */
const retryDelayAfterFailureMs = (failure: ReadFailure | null): number =>
  failure?.category === "throttled" && failure.retryAfterSeconds !== undefined
    ? Math.min(
        RETRY_AFTER_FAILURE_MS,
        Math.max(
          RETRY_AFTER_PENDING_COUNT_MS,
          failure.retryAfterSeconds * 1000,
        ),
      )
    : RETRY_AFTER_FAILURE_MS

/** When the workspace is discovered again: soon when the count was pending, after the shortest failure's retry, else in six hours. */
function nextDiscoveryDelayMs(outcome: {
  failureRetryMs: number | null
  isCountPending: boolean
}): number {
  if (outcome.isCountPending) {
    return RETRY_AFTER_PENDING_COUNT_MS
  }
  return outcome.failureRetryMs ?? DISCOVERY_PERIOD_MS
}

/**
 * Discovery of a workspace on every enabled network, then the sync plan, under
 * the workspace's ONE claim (`token` from the scan): a job that does not hold
 * it, or loses it midway, stops without writing. A network that fails never
 * stops the others.
 */
export async function discoverWorkspace(
  claim: DiscoveryClaim,
): Promise<boolean> {
  if (!isAdsSyncEnabled()) {
    return false
  }
  // With no network enabled for the workspace the plan below parks all its rows, so nothing is queued for them.
  const syncCredentials = await resolveSyncCredentials(claim.workspaceId)
  const now = new Date()
  if (!(await advertisingDiscoveryRepository.claim({ ...claim, now }))) {
    return false
  }
  let failureRetryMs: number | null = null
  const noteFailure = (failure: ReadFailure | null) => {
    const retryMs = retryDelayAfterFailureMs(failure)
    failureRetryMs =
      failureRetryMs === null ? retryMs : Math.min(failureRetryMs, retryMs)
  }
  let isCountPending = false
  try {
    for (const [network, credentialId] of syncCredentials) {
      try {
        const failure = await discoverNetwork(claim, network, credentialId, now)
        if (failure) {
          noteFailure(failure)
        }
      } catch (err) {
        if (err instanceof RunSupersededError) {
          return false
        }
        noteFailure(null)
        logger.error(
          { err, workspaceId: claim.workspaceId, network },
          "Ads account discovery failed",
        )
        await recordCrashedDiscovery(claim, network, now)
      }
    }
    try {
      await planSyncStates(claim, syncCredentials, now)
    } catch (err) {
      if (!(err instanceof ConsumerCountPendingError)) {
        throw err
      }
      // Not a failure: the claim is finished (ownership-checked) and comes due again in a minute.
      isCountPending = true
      logger.warn(
        { workspaceId: claim.workspaceId },
        "Ads sync planning waits for the fleet count",
      )
    }
  } catch (err) {
    if (err instanceof RunSupersededError) {
      return false
    }
    throw err
  }
  return await advertisingDiscoveryRepository.finish({
    ...claim,
    now,
    nextDiscoveryAt: new Date(
      now.getTime() + nextDiscoveryDelayMs({ failureRetryMs, isCountPending }),
    ),
  })
}
