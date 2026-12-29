import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  CONNECT_LINK_BUNDLE_CHILD_TTL_MS,
  CONNECT_LINK_BUNDLE_MAX_LIVE_ATTEMPTS,
  type ConnectLinkBundleStatus,
  type IntegrationType,
} from "@chatbotx.io/database/partials"
import {
  type ConnectLinkBundleProviderAccounts,
  type ConnectLinkBundleRow,
  connectLinkBundleRepository,
} from "@chatbotx.io/database/repositories"
import type { ConnectLinkModel } from "@chatbotx.io/database/types"
import { isBigintId } from "@chatbotx.io/utils/bigint-id"
import { BaseService } from "../base.service"
import { connectLinkService } from "../connect-link"
import {
  type IssuerPolicy,
  lockLiveIssuer,
  resolveIssuerPolicy,
} from "../connect-link/issuer-access"
import {
  connectLinkBundleBusyException,
  connectLinkBundleProviderUnavailableException,
  connectLinkUnavailableException,
  validationException,
} from "../errors"
import { hashToken } from "../workspace-api-token/credentials"

import {
  attemptTokenHash,
  CONNECT_LINK_BUNDLE_TOKEN_PREFIX,
  deriveConnectLinkBundleStatus,
  openBundleToken,
} from "./helpers"

const RETENTION_DAYS = 90
const PURGE_BUNDLE_LIMIT = 50
const PURGE_ROW_LIMIT = 500
const PURGE_MAX_STEPS = 5
const EXPIRED_TOKEN_CLEAR_LIMIT = 200

/** A Connect click: a freshly minted child, or the child an earlier identical click already minted. */
type ConnectLinkBundleAttempt =
  | { kind: "created"; link: ConnectLinkModel; token: string }
  | { kind: "replayed"; link: ConnectLinkModel }

/** The hosted page's side of a standing link: reading it by token, starting, finishing and releasing attempts, and the sweep. */
export class ConnectLinkBundleHostedService extends BaseService {
  /**
   * The hosted page's entry: the link behind a token, whatever its state. The
   * row and its status only: the page does not read the connected-account
   * count, so it is not computed.
   */
  async findByToken(
    token: string,
  ): Promise<
    | { bundle: ConnectLinkBundleRow; status: ConnectLinkBundleStatus }
    | undefined
  > {
    if (!token.startsWith(CONNECT_LINK_BUNDLE_TOKEN_PREFIX)) {
      return
    }
    const bundle = await connectLinkBundleRepository.findByTokenHash({
      tokenHash: await hashToken(token),
    })
    return bundle
      ? { bundle, status: deriveConnectLinkBundleStatus(bundle) }
      : undefined
  }

  /**
   * Per channel: live accounts connected through this link and the newest few.
   * `bundle` is a row the caller already read.
   */
  async summarizeAccounts(input: {
    bundle: Pick<ConnectLinkBundleRow, "id" | "workspaceId">
    perProvider: number
  }): Promise<ConnectLinkBundleProviderAccounts[]> {
    return await connectLinkBundleRepository.summarizeAccounts({
      workspaceId: input.bundle.workspaceId,
      bundleId: input.bundle.id,
      perProvider: input.perProvider,
    })
  }

  /**
   * The attempt a browser cookie proves, its link, and the link's address (only
   * while the link is active), all from one read: the cookie that is checked is
   * the cookie the address is released for, even when a "New link" races this
   * call. Undefined for a cookie that matches no attempt of a standing link, or
   * that is older than the attempts' cookie window.
   */
  async findAttemptByBrowserCookie(cookie: string | undefined): Promise<
    | {
        child: ConnectLinkModel
        bundle: ConnectLinkBundleRow
        status: ConnectLinkBundleStatus
        /** The link's plaintext token; null unless the link is active. */
        linkToken: string | null
      }
    | undefined
  > {
    const parsed = await connectLinkService.parseBrowserCookie(cookie)
    if (!parsed) {
      return
    }
    const found =
      await connectLinkBundleRepository.findAttemptByBrowserCookie(parsed)
    if (!found) {
      return
    }
    const status = deriveConnectLinkBundleStatus(found.bundle)
    const linkToken =
      status === "active" && found.tokenEncrypted
        ? await openBundleToken(found.tokenEncrypted, found.bundle)
        : null
    return { child: found.child, bundle: found.bundle, status, linkToken }
  }

  /** True when attempt `linkId` belongs to bundle `bundleId`. Reveals nothing else about the attempt. */
  async isAttemptOfBundle(input: {
    linkId: string
    bundleId: string
  }): Promise<boolean> {
    if (!isBigintId(input.linkId)) {
      return false
    }
    return (
      (await connectLinkBundleRepository.findChildBundleId({
        id: input.linkId,
      })) === input.bundleId
    )
  }

  /**
   * The "Last opened" beacon. At most one write per throttle window; a link
   * that is unknown, expired or turned off is a 410. `revision` and
   * `updatedAt` are never touched.
   */
  async recordOpened(token: string): Promise<void> {
    if (!token.startsWith(CONNECT_LINK_BUNDLE_TOKEN_PREFIX)) {
      throw connectLinkUnavailableException()
    }
    const tokenHash = await hashToken(token)
    if (await connectLinkBundleRepository.touchOpened({ tokenHash })) {
      return
    }
    const bundle = await connectLinkBundleRepository.findByTokenHash({
      tokenHash,
    })
    if (!bundle || deriveConnectLinkBundleStatus(bundle) !== "active") {
      throw connectLinkUnavailableException()
    }
  }

  /**
   * A Connect click for one channel: mints a single-use child link under the
   * bundle lock, so concurrent clicks cannot exceed the cap on occupied slots
   * (an attempt whose visitor left stops occupying one when its session
   * expires). The caller starts the OAuth session with the returned child and
   * calls `releaseAttempt` if that fails. `attemptToken` (one per card on the
   * page) makes a double submit return the same child; it is bound to its
   * provider.
   */
  async createAttempt(input: {
    token: string
    provider: IntegrationType
    attemptToken?: string
  }): Promise<ConnectLinkBundleAttempt> {
    if (!input.token.startsWith(CONNECT_LINK_BUNDLE_TOKEN_PREFIX)) {
      throw connectLinkUnavailableException()
    }
    const tokenHash = await hashToken(input.token)
    const attemptHash = input.attemptToken
      ? await attemptTokenHash(input.attemptToken)
      : null
    const issuerPolicy = await resolveIssuerPolicy()
    return await db.transaction(async (tx) => {
      // Lock order is issuer -> bundle, as in every deletion of an issuer (which
      // locks the user or token row first and the link second): the attempt
      // insert takes a key-share lock on its issuer, and taking that after the
      // bundle lock would close a cycle with them. The unlocked read only names
      // the issuer; the bundle is then locked by the token itself and the
      // issuer re-checked, so a "New link" or a turn-off that won the race
      // leaves nothing to start an attempt on.
      const preview = await connectLinkBundleRepository.findByTokenHash(
        { tokenHash },
        tx,
      )
      if (!preview) {
        throw connectLinkUnavailableException()
      }
      // The same rule as everywhere a link is used: every issuer still stands,
      // and a person is still an admin (a removal also revokes the links, but a
      // link can be opened in the instant before that commits).
      const issuerState = await lockLiveIssuer(preview, tx, issuerPolicy)
      // Locked by the token itself: behind a "New link" (or a turn-off) this
      // finds nothing once that commits, so the old URL starts no attempt.
      const bundle = await connectLinkBundleRepository.lockByTokenHash(
        { tokenHash },
        tx,
      )
      if (
        !(
          issuerState === "live" &&
          bundle &&
          bundle.issuerUserId === preview.issuerUserId &&
          bundle.issuerTokenId === preview.issuerTokenId
        ) ||
        deriveConnectLinkBundleStatus(bundle) !== "active"
      ) {
        throw connectLinkUnavailableException()
      }
      if (!bundle.providers.includes(input.provider)) {
        throw connectLinkBundleProviderUnavailableException()
      }
      if (attemptHash) {
        const replayed =
          await connectLinkBundleRepository.findChildByAttemptHash(
            { bundleId: bundle.id, attemptTokenHash: attemptHash },
            tx,
          )
        if (replayed) {
          if (replayed.provider !== input.provider) {
            throw validationException(
              "provider",
              "This attempt belongs to another channel.",
            )
          }
          return { kind: "replayed", link: replayed }
        }
      }
      const live = await connectLinkBundleRepository.countOccupiedChildren(
        { workspaceId: bundle.workspaceId, bundleId: bundle.id },
        tx,
      )
      if (live >= CONNECT_LINK_BUNDLE_MAX_LIVE_ATTEMPTS) {
        throw connectLinkBundleBusyException()
      }
      const now = Date.now()
      const childExpiry = new Date(now + CONNECT_LINK_BUNDLE_CHILD_TTL_MS)
      const created = await connectLinkService.createBundleChild(
        {
          workspaceId: bundle.workspaceId,
          bundleId: bundle.id,
          provider: input.provider,
          // Never outlives the link it came from.
          expiresAt:
            bundle.expiresAt && bundle.expiresAt < childExpiry
              ? bundle.expiresAt
              : childExpiry,
          attemptTokenHash: attemptHash,
          issuerUserId: bundle.issuerUserId,
          issuerTokenId: bundle.issuerTokenId,
          issuerCredentialId: bundle.issuerCredentialId,
        },
        tx,
      )
      return { kind: "created", ...created }
    })
  }

  /**
   * Gives up an attempt whose OAuth session could not be started: revokes the
   * child, but only while no session is bound to it. A bound session belongs
   * to a request that won the race (a double submit) and the browser may be
   * following it, so it is never revoked or cancelled here. `childToken` is the
   * capability that proves the caller minted this attempt (`createAttempt`
   * returns it only to the request that created the child); a caller without
   * it releases nothing. Returns true when the attempt was left alone because
   * another request's session is bound to it.
   */
  async releaseAttempt(input: {
    linkId: string
    workspaceId: string
    childToken: string
  }): Promise<boolean> {
    const childTokenHash = await hashToken(input.childToken)
    return await db.transaction(async (tx) => {
      const child = await connectLinkBundleRepository.lockChild(
        { id: input.linkId, workspaceId: input.workspaceId },
        tx,
      )
      if (!child || child.tokenHash !== childTokenHash) {
        return false
      }
      if (child.activeSessionId) {
        return true
      }
      await connectLinkBundleRepository.revokeLockedChild({ id: child.id }, tx)
      return false
    })
  }

  /**
   * A session of an attempt failed or was denied: ends the attempt (a no-op for
   * a one-off link, or when that session is no longer the bound one). The
   * visitor starts again with a fresh attempt, which keeps refusals from
   * filling the link's slots.
   */
  async finishFailedAttempt(input: {
    linkId: string
    sessionId: string
  }): Promise<void> {
    await connectLinkBundleRepository.finishFailedChild({
      id: input.linkId,
      sessionId: input.sessionId,
    })
  }

  /**
   * The link half of a connect, run inside the persisting transaction: consumes
   * the link (throws, rolling the whole connect back, when it is no longer
   * claimable) and, for an attempt of a standing link, records the account in
   * the same transaction, so the account and its `Connection` commit or roll
   * back together.
   */
  async completeConnect(input: {
    linkId: string
    sessionId: string
    resultConnectionId: string
    resultInboxId: string | null
    resultExternalAccountId: string
    tx: DatabaseClient
    /** Read before `tx` opened (`connectLinkService.resolveIssuerPolicy`). */
    issuerPolicy: IssuerPolicy
  }): Promise<void> {
    // Whoever commits a link-originated connect, the issuer is rechecked in
    // this transaction, so no caller can skip the rule.
    await connectLinkService.assertIssuerLive({
      id: input.linkId,
      tx: input.tx,
      policy: input.issuerPolicy,
    })
    const consumed = await connectLinkService.consumeOrThrow({
      id: input.linkId,
      sessionId: input.sessionId,
      resultConnectionId: input.resultConnectionId,
      resultInboxId: input.resultInboxId,
      resultExternalAccountId: input.resultExternalAccountId,
      tx: input.tx,
    })
    if (consumed.bundleId) {
      await connectLinkBundleRepository.upsertAccount(
        {
          workspaceId: consumed.workspaceId,
          bundleId: consumed.bundleId,
          provider: consumed.provider,
          connectionId: input.resultConnectionId,
        },
        input.tx,
      )
    }
  }

  /** Worker sweep: clears the token of expired links, then purges links finished past retention in bounded steps. */
  async sweep(): Promise<{ tokensCleared: number; purged: number }> {
    const tokensCleared = await connectLinkBundleRepository.clearExpiredTokens({
      limit: EXPIRED_TOKEN_CLEAR_LIMIT,
    })
    let purged = 0
    for (let step = 0; step < PURGE_MAX_STEPS; step++) {
      const result = await connectLinkBundleRepository.purgeFinishedStep({
        olderThanDays: RETENTION_DAYS,
        bundleLimit: PURGE_BUNDLE_LIMIT,
        rowLimit: PURGE_ROW_LIMIT,
      })
      purged += result.bundles
      if (result.accounts + result.links + result.bundles === 0) {
        break
      }
    }
    return { tokensCleared, purged }
  }
}
