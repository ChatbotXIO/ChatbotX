import { macTrackingService } from "@chatbotx.io/analytics"
import {
  db,
  type StatementTimeout,
  setLocalStatementTimeout,
  type Transaction,
} from "@chatbotx.io/database/client"
import type { QuotaLevelStore, QuotaRow } from "../quota-shared/level-store"
import type { MacAdmissionStrategy } from "./keys"

/**
 * Upper bound on any single statement inside the new-contact transaction.
 * `distributedLock.runExclusive` auto-extends the Redis lock while `fn` runs,
 * so a statement blocked in Postgres (row lock, hung connection) would hold
 * the owner's MAC lock indefinitely and jam every waiter behind it.
 */
const MAC_CREATE_STATEMENT_TIMEOUT: StatementTimeout = "30s"

export type ConsumeLevel = "user" | "pool" | "deployment"
export type { MacAdmissionStrategy } from "./keys"

export type QuotaLevel = {
  level: ConsumeLevel
  /** The row this level reads and writes (a user's `UserQuota`, or the deployment). */
  store: QuotaLevelStore
  quota: QuotaRow | null
}

export type QuotaContext = {
  tenantId: string
  /** Tenant owner (reseller). `null` for the root tenant (no pool). */
  ownerId: string | null
  /** Enterprise edition: the license deployment level gates every actor first. */
  deploymentEnabled?: boolean
}

export type CreateNewContactResult<T> = {
  value: T
  contactId: string
  contactInboxId: string
  inboxId: string
}

export type MacAdmissionArgs<T> = {
  ctx: QuotaContext
  levels: QuotaLevel[]
  ownerId: string
  workspaceId: string
  occurredAt: Date
  lockWaitSeconds: number
  create: (tx: Transaction) => Promise<CreateNewContactResult<T>>
}

export type NewContactTransactionResult<T> = {
  value: T
  counted: boolean
}

export type MacAdmissionResult<T> =
  | { ok: true; value: T }
  | { ok: false; level: ConsumeLevel }

export type MacAdmitter = <T>(
  args: MacAdmissionArgs<T>,
) => Promise<MacAdmissionResult<T>>

export type MacPostCommitArgs = {
  ctx: QuotaContext
  ownerId: string
  workspaceId: string
  counted: boolean
}

export const runNewContactTransaction = <T>(
  args: Pick<MacAdmissionArgs<T>, "workspaceId" | "occurredAt" | "create"> & {
    periodStart: Date | null
  },
): Promise<NewContactTransactionResult<T>> =>
  db.transaction(async (tx) => {
    await setLocalStatementTimeout(tx, MAC_CREATE_STATEMENT_TIMEOUT)
    const created = await args.create(tx)
    let counted = false
    if (args.periodStart) {
      const claim = await macTrackingService.claimNewActiveContact(
        {
          workspaceId: args.workspaceId,
          contactId: created.contactId,
          contactInboxId: created.contactInboxId,
          inboxId: created.inboxId,
          periodStart: args.periodStart,
          occurredAt: args.occurredAt,
        },
        tx,
      )
      counted = claim.counted
    }
    return { value: created.value, counted }
  })

/**
 * Atomic admission is safe only when every quota level has a resetting period.
 * The preference table handles the operational lock rollback switch first.
 */
const hasPeriod = (quota: QuotaLevel["quota"]): boolean =>
  quota?.periodStart != null && quota.periodEnd != null

/**
 * With a deployment level the pool's UTC-month period governs, so a user or
 * pool level that has no row, or has no MAC limit, is just an increment
 * (self-host users have no plan and `consume` upserts rows without a period).
 */
const levelAllowsAtomic = (
  { level, quota }: QuotaLevel,
  withDeployment: boolean,
): boolean => {
  if (level === "deployment" || !withDeployment) {
    return hasPeriod(quota)
  }
  return quota === null || quota.macLimit === null || hasPeriod(quota)
}

/**
 * Picks atomic admission when every level can be admitted by an increment,
 * else the owner lock.
 */
const resolveMacAdmissionStrategy = (input: {
  levels: QuotaLevel[]
}): MacAdmissionStrategy => {
  const withDeployment = input.levels.some(
    (level) => level.level === "deployment",
  )
  return input.levels.every((level) => levelAllowsAtomic(level, withDeployment))
    ? "atomic"
    : "lock"
}

/**
 * The anchor the new-contact ledger row is written under: the owner's own
 * billing period, else (enterprise) the deployment's UTC-month period.
 */
export const ledgerPeriodStart = (
  levels: QuotaLevel[],
  ownerId: string,
): Date | null =>
  levels.find((level) => level.store.id === ownerId)?.quota?.periodStart ??
  levels.find((level) => level.level === "deployment")?.quota?.periodStart ??
  null

type MacAdmissionResolution = {
  strategy: MacAdmissionStrategy
  levels: QuotaLevel[]
}

type MacAdmissionPreferenceResolver = (
  loadLevels: () => Promise<QuotaLevel[]>,
) => Promise<MacAdmissionResolution>

const macAdmissionPreferenceResolvers: Record<
  MacAdmissionStrategy,
  MacAdmissionPreferenceResolver
> = {
  lock: () => Promise.resolve({ strategy: "lock", levels: [] }),
  atomic: async (loadLevels) => {
    const levels = await loadLevels()
    return {
      strategy: resolveMacAdmissionStrategy({ levels }),
      levels,
    }
  },
}

export const resolveMacAdmissionPreference = (input: {
  preferred: MacAdmissionStrategy
  loadLevels: () => Promise<QuotaLevel[]>
}): Promise<MacAdmissionResolution> =>
  macAdmissionPreferenceResolvers[input.preferred](input.loadLevels)
