import {
  and,
  type DatabaseClient,
  db,
  eq,
  inArray,
  or,
  type SQL,
  sql,
} from "../../client"
import { connectLinkBundleModel, connectLinkModel } from "../../schema"
import {
  claimableLink,
  connectLinkRepository,
  issuedWithoutMembership,
} from "../connect-link/repository"
import { connectSessionRepository } from "../connect-session/repository"
import { activeBundle, NOW_SQL } from "./shared"

const ISSUER_REVOKE_BATCH = 100

/**
 * Locks the claimable children matched by `where`, revokes them, and cancels
 * their bound sessions in batches that erase both the authorization and the
 * pending next step. The lock is `FOR NO KEY UPDATE`, never `FOR UPDATE`: a
 * session insert takes `FOR KEY SHARE` on its attempt (`connectLinkId`) after
 * `FOR KEY SHARE` on the token that issued it (`actorTokenId`), and a revoke
 * holding the attempt with `FOR UPDATE` while it waits to delete that token
 * would deadlock against it. No key column changes here, so nothing is lost.
 */
export const revokeChildrenWhere = async (
  where: SQL | undefined,
  tx: DatabaseClient,
  options: { keepBrowserNonce?: boolean } = {},
): Promise<void> => {
  const children = await tx
    .select({
      id: connectLinkModel.id,
      workspaceId: connectLinkModel.workspaceId,
      activeSessionId: connectLinkModel.activeSessionId,
    })
    .from(connectLinkModel)
    .where(where)
    .orderBy(connectLinkModel.id)
    .for("no key update")
  if (children.length === 0) {
    return
  }
  const linkIds = children.map((child) => child.id)
  await tx
    .update(connectLinkModel)
    .set({
      revokedAt: sql`now()`,
      activeSessionId: null,
      // An untick keeps the nonce so the browser that was mid-attempt can still be told why.
      ...(options.keepBrowserNonce ? {} : { activeBrowserNonceHash: null }),
    })
    .where(inArray(connectLinkModel.id, linkIds))
  const sessions = children.flatMap((child) =>
    child.activeSessionId
      ? [{ id: child.activeSessionId, workspaceId: child.workspaceId }]
      : [],
  )
  for (const [workspaceId, workspaceSessions] of Map.groupBy(
    sessions,
    (session) => session.workspaceId,
  )) {
    await connectSessionRepository.cancelActiveByIds(
      { workspaceId, ids: workspaceSessions.map((session) => session.id) },
      tx,
    )
  }
}

/**
 * Issuer deletion. Lock order is the same as every other writer of a bundle:
 * the bundle rows first, then their children, then the sessions. The legacy
 * `connectLinkRepository.revokeByIssuer*` runs AFTER this (the methods below
 * call it), never before: bundle children carry the issuer too, and revoking
 * them first would take the child locks ahead of the bundle lock.
 */
const revokeIssuedBy = async (issuer: SQL | undefined, tx: DatabaseClient) => {
  let revokedBundles = 0
  // Batches of a bounded size: a revoked bundle leaves the predicate, so the
  // loop ends when none is left. Expired links are not touched: nothing can
  // start an attempt on them, and the sweep clears their token.
  for (;;) {
    const bundles = await tx
      .select({
        id: connectLinkBundleModel.id,
        workspaceId: connectLinkBundleModel.workspaceId,
      })
      .from(connectLinkBundleModel)
      .where(and(issuer, activeBundle()))
      .orderBy(connectLinkBundleModel.id)
      .limit(ISSUER_REVOKE_BATCH)
      .for("no key update")
    if (bundles.length === 0) {
      return revokedBundles
    }
    await revokeChildrenWhere(
      and(
        // Led by the workspace, as `ConnectLink_bundle_unfinished_idx` is.
        or(
          ...Array.from(
            Map.groupBy(bundles, (bundle) => bundle.workspaceId),
            ([workspaceId, workspaceBundles]) =>
              and(
                eq(connectLinkModel.workspaceId, workspaceId),
                inArray(
                  connectLinkModel.bundleId,
                  workspaceBundles.map((bundle) => bundle.id),
                ),
              ),
          ),
        ),
        claimableLink(),
      ),
      tx,
    )
    await tx
      .update(connectLinkBundleModel)
      .set({
        revokedAt: NOW_SQL(),
        tokenEncrypted: null,
        revision: sql`${connectLinkBundleModel.revision} + 1`,
      })
      .where(
        inArray(
          connectLinkBundleModel.id,
          bundles.map((bundle) => bundle.id),
        ),
      )
    revokedBundles += bundles.length
  }
}

/** Turns off the links an issuer made: the standing links first, then the legacy single-account ones, in that order. */
export const issuerRevocationMethods = {
  /** Turns off every active link a user issued (the account is being deleted). */
  async revokeByIssuerUser(
    input: { issuerUserId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const revoked = await revokeIssuedBy(
      eq(connectLinkBundleModel.issuerUserId, input.issuerUserId),
      tx,
    )
    await connectLinkRepository.revokeByIssuerUser(input, tx)
    return revoked
  },

  /** Turns off the active links a user issued in one workspace (the user was removed from it or lost admin access). */
  async revokeByIssuerUserInWorkspace(
    input: { issuerUserId: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const revoked = await revokeIssuedBy(
      and(
        eq(connectLinkBundleModel.issuerUserId, input.issuerUserId),
        eq(connectLinkBundleModel.workspaceId, input.workspaceId),
      ),
      tx,
    )
    await connectLinkRepository.revokeByIssuerUserInWorkspace(input, tx)
    return revoked
  },

  /** Turns off the active links of a workspace that a platform-support session issued (its window ended, or a new one opens). */
  async revokeBySupportIssuers(
    input: { workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const revoked = await revokeIssuedBy(
      and(
        eq(connectLinkBundleModel.workspaceId, input.workspaceId),
        issuedWithoutMembership(connectLinkBundleModel),
      ),
      tx,
    )
    await connectLinkRepository.revokeBySupportIssuers(input, tx)
    return revoked
  },

  /** Turns off every active link a workspace API token issued (the token is being deleted). */
  async revokeByIssuerToken(
    input: { issuerTokenId: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const revoked = await revokeIssuedBy(
      and(
        eq(connectLinkBundleModel.issuerTokenId, input.issuerTokenId),
        eq(connectLinkBundleModel.workspaceId, input.workspaceId),
      ),
      tx,
    )
    await connectLinkRepository.revokeByIssuerToken(
      { issuerTokenId: input.issuerTokenId },
      tx,
    )
    return revoked
  },

  /** Turns off every active link a credential issued (e.g. a deleted account token). */
  async revokeByIssuerCredential(
    input: { issuerCredentialId: string },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const revoked = await revokeIssuedBy(
      eq(connectLinkBundleModel.issuerCredentialId, input.issuerCredentialId),
      tx,
    )
    await connectLinkRepository.revokeByIssuerCredential(input, tx)
    return revoked
  },
}
