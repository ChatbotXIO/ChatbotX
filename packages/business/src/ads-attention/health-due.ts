import { db } from "@chatbotx.io/database/client"
import type {
  AdvertisingAuthorizationKind,
  IntegrationType,
} from "@chatbotx.io/database/partials"
import {
  adsAttentionRepository,
  advertisingInventoryRepository,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import { logger } from "../logger"
import { isAdsAttentionEnabled } from "./keys"

/** Accounts marked due per transaction. */
const HEALTH_DUE_BATCH_SIZE = 200

/**
 * The authorization kind a workspace `Connection` of a provider backs. Google
 * Ads has one connection per workspace, so its state change concerns every
 * account reached through a Google authorization of the workspace.
 */
const AUTHORIZATION_KIND_BY_CONNECTION_PROVIDER: Partial<
  Record<IntegrationType, AdvertisingAuthorizationKind>
> = {
  googleAds: "googleAds",
}

/**
 * Marks the health check of every ad account reached through one
 * authorization (or every authorization of a kind when `authorizationId` is
 * null) due now, after its connection became unusable (invalid, expired,
 * needs a reauth) or usable again: the health scanner then opens or resolves
 * `reconnect` within one scan, with no sync or discovery running. Called
 * right after the connection's own write committed.
 *
 * Bounded: pages of 200 accounts by account id, one short transaction each
 * under the workspace purge fence (a workspace being purged gets nothing). No
 * gate: each transaction only upserts the accounts' `AdsAttentionAccount` rows
 * in the one sorted order every writer uses, holds no other lock and waits for
 * no gate, so it cannot close a wait cycle; a scanner check that read the old
 * state commits first and this mark (the earlier due time wins) lands after
 * it. Best effort: a failure is logged, the caller goes on.
 */
export async function markAuthorizationAccountsDue(input: {
  workspaceId: string
  authorizationKind: AdvertisingAuthorizationKind
  authorizationId: string | null
}): Promise<void> {
  if (!isAdsAttentionEnabled()) {
    return
  }
  try {
    let afterAccountId: string | null = null
    for (;;) {
      const accounts =
        await advertisingInventoryRepository.listAuthorizationAccountKeys({
          ...input,
          afterAccountId,
          limit: HEALTH_DUE_BATCH_SIZE,
        })
      const lastAccount = accounts.at(-1)
      if (!lastAccount) {
        return
      }
      const isWorkspaceWritable = await db.transaction(async (tx) => {
        if (
          !(await workspaceRepository.lockWorkspaceForChildWrite(
            { workspaceId: input.workspaceId },
            tx,
          ))
        ) {
          return false
        }
        await adsAttentionRepository.markHealthCheckDue(
          accounts.map((account) => ({
            workspaceId: input.workspaceId,
            network: account.network,
            adAccountKey: account.accountKey,
          })),
          new Date(),
          tx,
        )
        return true
      })
      if (!isWorkspaceWritable || accounts.length < HEALTH_DUE_BATCH_SIZE) {
        return
      }
      afterAccountId = lastAccount.accountId
    }
  } catch (err) {
    logger.warn(
      {
        err,
        workspaceId: input.workspaceId,
        authorizationKind: input.authorizationKind,
        authorizationId: input.authorizationId,
      },
      "Ads attention health checks were not marked due after a connection change",
    )
  }
}

/**
 * As `markAuthorizationAccountsDue`, for a workspace `Connection` whose
 * usability changed (active <-> not active); a provider that backs no ad
 * authorization does nothing.
 */
export async function markConnectionAccountsDue(input: {
  workspaceId: string
  provider: IntegrationType
}): Promise<void> {
  const authorizationKind =
    AUTHORIZATION_KIND_BY_CONNECTION_PROVIDER[input.provider]
  if (authorizationKind) {
    await markAuthorizationAccountsDue({
      workspaceId: input.workspaceId,
      authorizationKind,
      authorizationId: null,
    })
  }
}
