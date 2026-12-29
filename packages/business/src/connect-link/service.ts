import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  CONNECT_LINK_DEFAULT_TTL_DAYS,
  CONNECT_LINK_MAX_TTL_DAYS,
  type ConnectLinkStatus,
  type IntegrationType,
} from "@chatbotx.io/database/partials"
import { connectLinkRepository } from "@chatbotx.io/database/repositories"
import type { ConnectLinkModel } from "@chatbotx.io/database/types"
import { encryptUtils } from "@chatbotx.io/encryption"
import { createId } from "@chatbotx.io/utils"
import { isBigintId } from "@chatbotx.io/utils/bigint-id"
import { z } from "zod"
import { BaseService } from "../base.service"
import {
  ChatbotXException,
  connectLinkUnavailableException,
  notFoundException,
} from "../errors"
import { logger } from "../logger"
import { checkSsrfSafety } from "../net/ssrf-guard"
import {
  hashToken,
  randomUrlSafeString,
  TOKEN_BYTES,
  TOKEN_PREFIX_DISPLAY_LENGTH,
} from "../workspace-api-token/credentials"
import {
  type IssuerPolicy,
  type LinkIssuer,
  lockLiveIssuer,
  requireLiveIssuer,
  resolveIssuerPolicy,
} from "./issuer-access"

export const CONNECT_LINK_TOKEN_PREFIX = "cbx_cl_"
const MAX_CALLBACK_URL_LENGTH = 2048
const SECRET_BYTES = 32
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_LIST_LIMIT = 100

const callbackSecretAad = (linkId: string): string =>
  `connect-link-callback:${linkId}`

const encryptedSecretSchema = z.object({ secret: z.string().min(1) })

const invalidCallbackUrlException = () =>
  new ChatbotXException(
    "Callback URL must be an absolute https URL without credentials.",
    "validation",
    400,
  )

const validateCallbackUrl = async (callbackUrl: string | null | undefined) => {
  if (!callbackUrl) {
    return null
  }
  if (callbackUrl.length > MAX_CALLBACK_URL_LENGTH) {
    throw invalidCallbackUrlException()
  }
  let url: URL
  try {
    url = new URL(callbackUrl)
  } catch {
    throw invalidCallbackUrlException()
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw invalidCallbackUrlException()
  }
  // Delivery pins and re-checks the address; checking here too turns a URL
  // that can never be delivered (private / loopback / unresolvable) into an
  // immediate 400 instead of ~2 hours of silent retries.
  const safety = await checkSsrfSafety(url.toString())
  if (safety.unsafe && safety.reason === "lookupFailed") {
    // Not the caller's mistake: the resolver could not answer. Retryable.
    logger.warn(
      { host: url.hostname },
      "Connect link callback URL could not be resolved",
    )
    throw new ChatbotXException(
      "Callback URL could not be checked right now. Try again shortly.",
      "serviceUnavailable",
      503,
    )
  }
  if (safety.unsafe) {
    throw new ChatbotXException(
      "Callback URL must resolve to a public address.",
      "validation",
      400,
    )
  }
  return url.toString()
}

/**
 * Derived status, checked in the order revoked → connected → expired. That is
 * only how a row is read: `revoke` and `consume` both require a live,
 * unexpired link, so a link never actually carries two terminal marks.
 */
export const deriveConnectLinkStatus = (
  link: Pick<
    ConnectLinkModel,
    "revokedAt" | "consumedAt" | "expiresAt" | "activeSessionId"
  >,
  now: Date = new Date(),
): ConnectLinkStatus => {
  if (link.revokedAt) {
    return "revoked"
  }
  if (link.consumedAt) {
    return "connected"
  }
  if (link.expiresAt <= now) {
    return "expired"
  }
  return link.activeSessionId ? "in_progress" : "pending"
}

export type CreateConnectLinkInput = {
  workspaceId: string
  provider: IntegrationType
  reconnectConnectionId?: string | null
  expiresInDays?: number
  callbackUrl?: string | null
  issuerUserId?: string | null
  issuerTokenId?: string | null
  issuerCredentialId?: string | null
}

class ConnectLinkService extends BaseService {
  async create(input: CreateConnectLinkInput): Promise<{
    link: ConnectLinkModel
    token: string
    callbackSecret: string | null
  }> {
    const days = input.expiresInDays ?? CONNECT_LINK_DEFAULT_TTL_DAYS
    if (
      !Number.isInteger(days) ||
      days < 1 ||
      days > CONNECT_LINK_MAX_TTL_DAYS
    ) {
      throw new ChatbotXException(
        `Link lifetime must be between 1 and ${CONNECT_LINK_MAX_TTL_DAYS} days.`,
        "validation",
        400,
      )
    }
    const callbackUrl = await validateCallbackUrl(input.callbackUrl)
    const id = createId()
    const token = `${CONNECT_LINK_TOKEN_PREFIX}${randomUrlSafeString(TOKEN_BYTES)}`
    const callbackSecret = callbackUrl
      ? randomUrlSafeString(SECRET_BYTES)
      : null
    // Everything slow, and every read on another connection, is prepared before
    // the issuers are locked.
    const issuerPolicy = await resolveIssuerPolicy()
    const values = {
      id,
      workspaceId: input.workspaceId,
      provider: input.provider,
      purpose: input.reconnectConnectionId
        ? ("reconnect" as const)
        : ("connect" as const),
      reconnectConnectionId: input.reconnectConnectionId ?? null,
      tokenHash: await hashToken(token),
      tokenPrefix: token.slice(0, TOKEN_PREFIX_DISPLAY_LENGTH),
      expiresAt: new Date(Date.now() + days * DAY_MS),
      issuerUserId: input.issuerUserId ?? null,
      issuerTokenId: input.issuerTokenId ?? null,
      issuerCredentialId: input.issuerCredentialId ?? null,
      callbackUrl,
      callbackSecretEncrypted: callbackSecret
        ? await encryptUtils.encryptObject(
            { secret: callbackSecret },
            callbackSecretAad(id),
          )
        : null,
    }

    // The issuers are locked first, then the row is written: a revoke of the
    // issuing token, grant or admin access either commits before (nothing is
    // written) or waits and then turns this link off with the rest.
    const link = await db.transaction(async (tx) => {
      await requireLiveIssuer(values, tx, issuerPolicy)
      return await connectLinkRepository.insert(values, tx)
    })
    await this.safeAudit(
      "create",
      `issued connect link "${link.id}" for ${link.provider}`,
    )
    return { link, token, callbackSecret }
  }

  /**
   * Whether the issuer of a link still stands (see `lockLiveIssuer`). On the
   * caller's transaction (with the policy read before it opened) the locks last
   * until it ends; alone, it is a check made now.
   */
  async isIssuerLive(
    link: LinkIssuer,
    caller?: { tx: DatabaseClient; policy: IssuerPolicy },
  ): Promise<boolean> {
    const live = async (tx: DatabaseClient, policy: IssuerPolicy) =>
      (await lockLiveIssuer(link, tx, policy)) === "live"
    if (caller) {
      return await live(caller.tx, caller.policy)
    }
    const policy = await resolveIssuerPolicy()
    return await db.transaction((tx) => live(tx, policy))
  }

  /**
   * A single-use attempt minted by a standing bundle, inside the caller's
   * transaction (which holds the bundle lock). It never carries a callback:
   * bundle links poll their results.
   */
  async createBundleChild(
    input: {
      workspaceId: string
      bundleId: string
      provider: IntegrationType
      expiresAt: Date
      attemptTokenHash: string | null
      issuerUserId: string | null
      issuerTokenId: string | null
      issuerCredentialId: string | null
    },
    tx: DatabaseClient,
  ): Promise<{ link: ConnectLinkModel; token: string }> {
    const token = `${CONNECT_LINK_TOKEN_PREFIX}${randomUrlSafeString(TOKEN_BYTES)}`
    const link = await connectLinkRepository.insertBundleChild(
      {
        workspaceId: input.workspaceId,
        bundleId: input.bundleId,
        bundleAttemptTokenHash: input.attemptTokenHash,
        provider: input.provider,
        purpose: "connect",
        tokenHash: await hashToken(token),
        tokenPrefix: token.slice(0, TOKEN_PREFIX_DISPLAY_LENGTH),
        expiresAt: input.expiresAt,
        issuerUserId: input.issuerUserId,
        issuerTokenId: input.issuerTokenId,
        issuerCredentialId: input.issuerCredentialId,
      },
      tx,
    )
    return { link, token }
  }

  async findByToken(token: string): Promise<ConnectLinkModel | undefined> {
    if (!token.startsWith(CONNECT_LINK_TOKEN_PREFIX)) {
      return
    }
    return await connectLinkRepository.findByTokenHash({
      tokenHash: await hashToken(token),
    })
  }

  async requireForWorkspace(input: {
    id: string
    workspaceId: string
  }): Promise<ConnectLinkModel> {
    const link = await connectLinkRepository.findByIdForWorkspace(input)
    if (!link) {
      throw notFoundException("Connect link not found")
    }
    return link
  }

  async listForWorkspace(input: {
    workspaceId: string
    before?: string
    limit?: number
  }): Promise<{ data: ConnectLinkModel[]; nextCursor: string | null }> {
    const limit = Math.min(input.limit ?? 25, MAX_LIST_LIMIT)
    const rows = await connectLinkRepository.listByWorkspace({
      workspaceId: input.workspaceId,
      before: input.before,
      limit: limit + 1,
    })
    const data = rows.slice(0, limit)
    return {
      data,
      nextCursor: rows.length > limit ? (data.at(-1)?.id ?? null) : null,
    }
  }

  async revoke(input: {
    id: string
    workspaceId: string
  }): Promise<ConnectLinkModel> {
    const revoked = await connectLinkRepository.revoke(input)
    if (!revoked) {
      // Already revoked/consumed, or missing: report the current row.
      return await this.requireForWorkspace(input)
    }
    await this.safeAudit("delete", `revoked connect link "${revoked.id}"`)
    return revoked
  }

  /** Binds a fresh session to the link; false when the link is no longer claimable. */
  async bindSession(input: {
    id: string
    sessionId: string
    browserNonce?: string
  }): Promise<boolean> {
    const { browserNonce, ...rest } = input
    return Boolean(
      await connectLinkRepository.bindSession({
        ...rest,
        browserNonceHash: browserNonce ? await hashToken(browserNonce) : null,
      }),
    )
  }

  /** A random per-start nonce for the browser cookie; only its hash is stored. */
  newBrowserNonce(): string {
    return randomUrlSafeString(TOKEN_BYTES)
  }

  /**
   * Resolves the cookie `"<linkId>.<nonce>"` to its link, only when the nonce
   * is the one bound to the link's active session. The cookie never holds the
   * link token, and a second visitor to the same link cannot adopt it. The
   * nonce hash survives `releaseSession` on purpose, so the cookie still
   * matches after the session ended (failed or denied) and that browser can
   * see why; the next `bindSession` replaces it.
   */
  async findByBrowserCookie(
    cookie: string | undefined,
  ): Promise<ConnectLinkModel | undefined> {
    const parsed = await this.parseBrowserCookie(cookie)
    if (!parsed) {
      return
    }
    const link = await connectLinkRepository.findById({ id: parsed.linkId })
    return link?.activeBrowserNonceHash === parsed.nonceHash ? link : undefined
  }

  /** The attempt id and the stored form (hash) of the nonce of a `"<linkId>.<nonce>"` cookie; undefined when it is malformed. */
  async parseBrowserCookie(
    cookie: string | undefined,
  ): Promise<{ linkId: string; nonceHash: string } | undefined> {
    const [linkId, nonce] = cookie?.split(".") ?? []
    if (!(linkId && nonce && isBigintId(linkId))) {
      return
    }
    return { linkId, nonceHash: await hashToken(nonce) }
  }

  /** True when `cookie` is the browser that started this link's active session. */
  async isActiveBrowser(
    link: ConnectLinkModel,
    cookie: string | undefined,
  ): Promise<boolean> {
    const match = await this.findByBrowserCookie(cookie)
    return match?.id === link.id
  }

  async releaseSession(input: {
    id: string
    sessionId: string
  }): Promise<void> {
    await connectLinkRepository.releaseSession(input)
  }

  /** Commit step: exactly one session can consume a link. */
  async consume(input: {
    id: string
    sessionId: string
    resultConnectionId: string
    resultInboxId?: string | null
    resultExternalAccountId?: string | null
    tx?: DatabaseClient
  }): Promise<ConnectLinkModel | undefined> {
    const { tx, ...rest } = input
    return await connectLinkRepository.consume(rest, tx)
  }

  /**
   * Commit-time recheck run inside the persisting transaction: consumes the
   * link for this session or throws, which rolls the whole connect back.
   */
  async consumeOrThrow(input: {
    id: string
    sessionId: string
    resultConnectionId: string
    resultInboxId?: string | null
    resultExternalAccountId?: string | null
    tx: DatabaseClient
  }): Promise<ConnectLinkModel> {
    const consumed = await this.consume(input)
    if (!consumed) {
      throw connectLinkUnavailableException()
    }
    return consumed
  }

  /** Throws unless the link exists and its issuer still stands, on the caller's transaction. */
  async assertIssuerLive(input: {
    id: string
    tx: DatabaseClient
    policy: IssuerPolicy
  }): Promise<void> {
    // Read on the caller's transaction: the caller already holds a connection,
    // and a second one would starve a small pool.
    const link = await connectLinkRepository.findById(
      { id: input.id },
      input.tx,
    )
    if (
      !(
        link &&
        (await this.isIssuerLive(link, { tx: input.tx, policy: input.policy }))
      )
    ) {
      throw connectLinkUnavailableException()
    }
  }

  /** Throws unless the link is still claimable and bound to this session. */
  async assertBoundToSession(input: {
    id: string
    sessionId: string
  }): Promise<ConnectLinkModel> {
    const link = await connectLinkRepository.findById({ id: input.id })
    if (
      !link ||
      link.activeSessionId !== input.sessionId ||
      deriveConnectLinkStatus(link) !== "in_progress"
    ) {
      throw connectLinkUnavailableException()
    }
    return link
  }

  async readCallbackSecret(link: ConnectLinkModel): Promise<string | null> {
    if (!link.callbackSecretEncrypted) {
      return null
    }
    const { secret } = await encryptUtils.decryptObject(
      link.callbackSecretEncrypted as Parameters<
        typeof encryptUtils.decryptObject
      >[0],
      encryptedSecretSchema,
      callbackSecretAad(link.id),
    )
    return secret
  }
}

export const connectLinkService = new ConnectLinkService()
