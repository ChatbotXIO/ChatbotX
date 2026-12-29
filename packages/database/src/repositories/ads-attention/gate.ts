import { type DatabaseClient, type SQL, sql } from "../../client"
import type { AdvertisingNetwork } from "../../partials"
import { advertisingAccountModel } from "../../schema"
import { workspaceRepository } from "../workspace/repository"

/** An ad account by its natural key: the gate's key, stable when the inventory row is deleted and created again. */
export type AdsAttentionAccountKey = {
  workspaceId: string
  network: AdvertisingNetwork
  adAccountKey: string
}

/** An account whose gate is held: its natural key, and false once its workspace's purge started (write no attention then). */
export type GatedAccount = {
  key: AdsAttentionAccountKey
  isWorkspaceWritable: boolean
}

/** What trying a gate found: taken, busy (its owner is at work), or taken on a workspace being purged (write nothing). */
export type AccountGateAttempt = "locked" | "busy" | "purging"

/**
 * The workspace purge fence of every workspace of `workspaceIds` (sorted, one
 * key share each, held until commit): true when none of them is being purged.
 * Taken before the gates, so every writer locks fence, gates, rows in the
 * same order (the order of the inventory's own fenced writers).
 */
async function lockWorkspaceFences(
  workspaceIds: readonly string[],
  tx: DatabaseClient,
): Promise<boolean> {
  let isWritable = true
  for (const workspaceId of [...new Set(workspaceIds)].sort()) {
    isWritable =
      (await workspaceRepository.lockWorkspaceForChildWrite(
        { workspaceId },
        tx,
      )) && isWritable
  }
  return isWritable
}

/** The workspace of an inventory account by its row id (no lock), or null when the row does not exist. */
async function findAccountWorkspaceId(
  advertisingAccountId: string,
  tx: DatabaseClient,
): Promise<string | null> {
  const result = await tx.execute<{ workspaceId: string }>(sql`
    SELECT ${advertisingAccountModel.workspaceId}::text AS "workspaceId"
    FROM ${advertisingAccountModel}
    WHERE ${advertisingAccountModel.id} = ${advertisingAccountId}
  `)
  return result.rows[0]?.workspaceId ?? null
}

/** The advisory lock id of an account: SQL text parts, so a key built from a row and one built from values hash the same. */
const buildGateLockId = (parts: {
  workspaceId: SQL
  network: SQL
  adAccountKey: SQL
}) =>
  sql`hashtextextended(concat('ads-account:', ${parts.workspaceId}, ':', ${parts.network}, ':', ${parts.adAccountKey}), 0)`

const buildGateText = (key: AdsAttentionAccountKey) =>
  `ads-account:${key.workspaceId}:${key.network}:${key.adAccountKey}`

/** Built per call, not at import: a module that only imports this file never touches the query builder. */
const buildAccountRowGateLockId = () =>
  buildGateLockId({
    workspaceId: sql`${advertisingAccountModel.workspaceId}::text`,
    network: sql`${advertisingAccountModel.network}::text`,
    adAccountKey: sql`${advertisingAccountModel.accountKey}`,
  })

/**
 * The logical-account gate (design B, `out/plan/ads-stage-2-pr2-progress.md`):
 * a transaction-scoped advisory lock on the account's natural key, taken
 * BEFORE any row lock of the account by every writer of its inventory, sync
 * state, access paths, jobs and attention state (inventory claim, write and
 * settle, the sync scheduler, manual requests and cancels, discovery,
 * account deletion, the health scanner, retention). Lock order everywhere:
 * discovery rows, then gates, then account rows (`AdvertisingAccount`,
 * `AdvertisingSyncState`, `AdvertisingAccountAccess`, `AdvertisingSyncJob`),
 * then `AdsAttentionAccount`, `AdsAttentionChange`, `AdsAttentionItem`,
 * `AdsAttentionEvent`. Several gates are always taken in one sorted order.
 * It works when the account row does not exist yet (creation) or any more
 * (deletion). A single-statement update of one row that takes no other
 * lock (the heartbeat) needs no gate: it cannot close a wait cycle. Nor does
 * marking health due after a connection change (`markAuthorizationAccountsDue`):
 * its short transaction upserts only `AdsAttentionAccount` rows, in the one
 * sorted order every writer uses, and waits for no gate.
 *
 * Every gate is taken after the workspace purge fence
 * (`workspaceRepository.lockWorkspaceForChildWrite`), and says whether the
 * workspace is being purged: a writer then writes no attention row (an
 * insert after the purge drained the attention tables would refill them).
 * Updates and deletes of existing rows need no fence (they cannot refill).
 */
export const adsAttentionGateRepository = {
  /**
   * Waits for the gates of every key, sorted and deduplicated (one statement;
   * `unnest` keeps the array order), after the purge fences of their
   * workspaces. True when no workspace of the keys is being purged.
   */
  async lockAccountGates(
    keys: readonly AdsAttentionAccountKey[],
    tx: DatabaseClient,
  ): Promise<boolean> {
    const gateTexts = [...new Set(keys.map(buildGateText))].sort()
    if (gateTexts.length === 0) {
      return true
    }
    const isWorkspaceWritable = await lockWorkspaceFences(
      keys.map((key) => key.workspaceId),
      tx,
    )
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(gate_text, 0)) FROM unnest(${sql.param(gateTexts)}::text[]) AS gate(gate_text)`,
    )
    return isWorkspaceWritable
  },

  /** Takes the gate (after the purge fence) only when it is free: batch paths skip a busy account (its owner is working on it) instead of waiting. */
  async tryLockAccountGate(
    key: AdsAttentionAccountKey,
    tx: DatabaseClient,
  ): Promise<AccountGateAttempt> {
    const isWorkspaceWritable = await lockWorkspaceFences([key.workspaceId], tx)
    const result = await tx.execute<{ locked: boolean }>(
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${buildGateText(key)}, 0)) AS "locked"`,
    )
    if (result.rows[0]?.locked !== true) {
      return "busy"
    }
    return isWorkspaceWritable ? "locked" : "purging"
  },

  /**
   * Waits for the gate of an inventory account by its row id (after its
   * workspace's purge fence) and returns its natural key, or null when the
   * row does not exist (nothing of it is left to write). The row is read
   * without a lock (fence and gate first, rows after).
   */
  async lockAccountGateById(
    advertisingAccountId: string,
    tx: DatabaseClient,
  ): Promise<GatedAccount | null> {
    const workspaceId = await findAccountWorkspaceId(advertisingAccountId, tx)
    if (workspaceId === null) {
      return null
    }
    const isWorkspaceWritable = await lockWorkspaceFences([workspaceId], tx)
    const result = await tx.execute<AdsAttentionAccountKey>(sql`
      SELECT ${advertisingAccountModel.workspaceId}::text AS "workspaceId",
        ${advertisingAccountModel.network}::text AS "network",
        ${advertisingAccountModel.accountKey} AS "adAccountKey",
        pg_advisory_xact_lock(${buildAccountRowGateLockId()})
      FROM ${advertisingAccountModel}
      WHERE ${advertisingAccountModel.id} = ${advertisingAccountId}
    `)
    const [row] = result.rows
    return row
      ? {
          key: {
            workspaceId: row.workspaceId,
            network: row.network,
            adAccountKey: row.adAccountKey,
          },
          isWorkspaceWritable,
        }
      : null
  },

  /** As `lockAccountGateById`, without waiting: null when the row is gone or its gate is busy. */
  async tryLockAccountGateById(
    advertisingAccountId: string,
    tx: DatabaseClient,
  ): Promise<GatedAccount | null> {
    const workspaceId = await findAccountWorkspaceId(advertisingAccountId, tx)
    if (workspaceId === null) {
      return null
    }
    const isWorkspaceWritable = await lockWorkspaceFences([workspaceId], tx)
    const result = await tx.execute<
      AdsAttentionAccountKey & { locked: boolean }
    >(sql`
      SELECT ${advertisingAccountModel.workspaceId}::text AS "workspaceId",
        ${advertisingAccountModel.network}::text AS "network",
        ${advertisingAccountModel.accountKey} AS "adAccountKey",
        pg_try_advisory_xact_lock(${buildAccountRowGateLockId()}) AS "locked"
      FROM ${advertisingAccountModel}
      WHERE ${advertisingAccountModel.id} = ${advertisingAccountId}
    `)
    const [row] = result.rows
    return row?.locked
      ? {
          key: {
            workspaceId: row.workspaceId,
            network: row.network,
            adAccountKey: row.adAccountKey,
          },
          isWorkspaceWritable,
        }
      : null
  },
}
