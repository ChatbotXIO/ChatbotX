import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  FACEBOOK_PAGE_HELPER_ACCOUNT_LIMIT,
  FACEBOOK_PAGE_HELPER_COOLDOWN_MS,
  FACEBOOK_PAGE_HELPER_INVITE_TTL_MS,
  type FacebookPageHelperAccountStatus,
} from "@chatbotx.io/database/partials"
import {
  type FacebookHelperPage,
  type FacebookPageHelperSettings,
  facebookPageHelperAccountRepository,
  facebookPageHelperInviteRepository,
} from "@chatbotx.io/database/repositories"
import type {
  FacebookPageHelperAccountModel,
  FacebookPageHelperInviteModel,
} from "@chatbotx.io/database/types"
import { type EncryptedData, encryptUtils } from "@chatbotx.io/encryption"
import { createId } from "@chatbotx.io/utils"
import { z } from "zod"
import { BaseService } from "../base.service"
import { ChatbotXException, notFoundException } from "../errors"

/** What the API and the UI see of a helper account: never the token. */
export type FacebookPageHelperAccountView = Pick<
  FacebookPageHelperAccountModel,
  | "id"
  | "inboxId"
  | "pageId"
  | "facebookUserId"
  | "facebookUserName"
  | "status"
  | "cooldownUntil"
  | "lastError"
  | "lastUsedAt"
  | "useCount"
  | "tokenExpiresAt"
  | "createdAt"
>

export type FacebookPageHelperOverview = {
  settings: FacebookPageHelperSettings
  limit: number
  items: FacebookPageHelperAccountView[]
}

/** The helper account a send used, with its decrypted page token. */
export type PickedFacebookHelper = {
  id: string
  facebookUserId: string
  accessToken: string
}

/** Why a send must not use the page's own token: no helper left and no fallback. */
export const NO_USABLE_HELPER_ACCOUNT_CODE = "noUsableHelperAccount"
export const HELPER_ACCOUNT_LIMIT_REACHED_CODE = "helperAccountLimitReached"

const helperLimitReached = () =>
  new ChatbotXException(
    `This page already has ${FACEBOOK_PAGE_HELPER_ACCOUNT_LIMIT} helper accounts; remove one first`,
    HELPER_ACCOUNT_LIMIT_REACHED_CODE,
  )

const storedTokenSchema = z.object({ accessToken: z.string().min(1) })

/** Binds a stored token to its page and user, so a blob copied to another row will not decrypt. */
const tokenAad = (inboxId: string, facebookUserId: string) =>
  `FacebookPageHelperAccount:${inboxId}:${facebookUserId}`

const toView = (
  row: FacebookPageHelperAccountModel,
): FacebookPageHelperAccountView => ({
  id: row.id,
  inboxId: row.inboxId,
  pageId: row.pageId,
  facebookUserId: row.facebookUserId,
  facebookUserName: row.facebookUserName,
  status: row.status,
  cooldownUntil: row.cooldownUntil,
  lastError: row.lastError,
  lastUsedAt: row.lastUsedAt,
  useCount: row.useCount,
  tokenExpiresAt: row.tokenExpiresAt,
  createdAt: row.createdAt,
})

const toSettings = (page: FacebookHelperPage): FacebookPageHelperSettings => ({
  commentHelperEnabled: page.commentHelperEnabled,
  commentHelperForInboxReplies: page.commentHelperForInboxReplies,
  commentHelperFallbackToMainToken: page.commentHelperFallbackToMainToken,
})

export const HELPER_INVITE_UNUSABLE_CODE = "helperInviteUnusable"
export const HELPER_IS_PAGE_ADMIN_CODE = "helperIsPageAdmin"

/** What the API and the UI see of an invite link: never the token or its hash. */
export type FacebookPageHelperInviteView = Pick<
  FacebookPageHelperInviteModel,
  "id" | "inboxId" | "workspaceId" | "expiresAt" | "createdAt"
>

const toInviteView = (
  row: FacebookPageHelperInviteModel,
): FacebookPageHelperInviteView => ({
  id: row.id,
  inboxId: row.inboxId,
  workspaceId: row.workspaceId,
  expiresAt: row.expiresAt,
  createdAt: row.createdAt,
})

const inviteUnusable = () =>
  new ChatbotXException(
    "This invite link was already used, revoked or has expired",
    HELPER_INVITE_UNUSABLE_CODE,
  )

const INVITE_TOKEN_BYTES = 32
/** base64url of 32 bytes: 43 characters. Anything else is not a link we made. */
const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

const BASE64_PLUS = /\+/g
const BASE64_SLASH = /\//g
const BASE64_PADDING = /=+$/

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(BASE64_PLUS, "-")
    .replace(BASE64_SLASH, "_")
    .replace(BASE64_PADDING, "")

/** Web Crypto only: the business barrel must stay Edge-safe. */
const generateInviteToken = (): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(INVITE_TOKEN_BYTES)))

const hashInviteToken = async (token: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token),
  )
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")
}

/**
 * The shared store of `connect` and `connectViaInvite`, run under the page row
 * lock. Refuses the page's own admin account (helpers exist to spare it), a
 * token for another page, and a new account once the page is full; a reconnect
 * of an existing account refreshes its token and never counts.
 */
async function storeHelperInTx(
  tx: DatabaseClient,
  page: FacebookHelperPage,
  input: {
    pageId: string
    facebookUserId: string
    facebookUserName: string
    pageAccessToken: string
  },
): Promise<{ row: FacebookPageHelperAccountModel; reconnected: boolean }> {
  if (page.pageId !== input.pageId) {
    throw new ChatbotXException(
      "This Facebook account's token is for another page",
      "helperAccountWrongPage",
    )
  }
  if (page.adminFacebookUserId === input.facebookUserId) {
    throw new ChatbotXException(
      "This is the account that connected the page; use another Facebook account as a helper",
      HELPER_IS_PAGE_ADMIN_CODE,
    )
  }
  const existing = await facebookPageHelperAccountRepository.findByFacebookUser(
    { inboxId: page.inboxId, facebookUserId: input.facebookUserId },
    tx,
  )
  if (!existing) {
    const total = await facebookPageHelperAccountRepository.countByInbox(
      page.inboxId,
      tx,
    )
    if (total >= FACEBOOK_PAGE_HELPER_ACCOUNT_LIMIT) {
      throw helperLimitReached()
    }
  }
  const auth: EncryptedData = await encryptUtils.encryptObject(
    { accessToken: input.pageAccessToken },
    tokenAad(page.inboxId, input.facebookUserId),
  )
  const row = await facebookPageHelperAccountRepository.upsert(
    {
      id: createId(),
      workspaceId: page.workspaceId,
      inboxId: page.inboxId,
      pageId: page.pageId,
      facebookUserId: input.facebookUserId,
      facebookUserName: input.facebookUserName,
      auth,
      tokenExpiresAt: null,
    },
    tx,
  )
  return { row, reconnected: Boolean(existing) }
}

class FacebookPageHelperAccountService extends BaseService {
  /** 404 unless `channelId` is a Messenger channel of the workspace. */
  async requirePage(input: {
    workspaceId: string
    channelId: string
  }): Promise<FacebookHelperPage> {
    const page = await facebookPageHelperAccountRepository.findPage({
      workspaceId: input.workspaceId,
      integrationId: input.channelId,
    })
    if (!page) {
      throw notFoundException("Messenger channel not found")
    }
    return page
  }

  /** The page's switches and helper accounts. */
  async getOverview(input: {
    workspaceId: string
    channelId: string
  }): Promise<FacebookPageHelperOverview> {
    const page = await this.requirePage(input)
    const rows = await facebookPageHelperAccountRepository.listByInbox({
      workspaceId: input.workspaceId,
      inboxId: page.inboxId,
    })
    return {
      settings: toSettings(page),
      limit: FACEBOOK_PAGE_HELPER_ACCOUNT_LIMIT,
      items: rows.map(toView),
    }
  }

  /**
   * Refuses up front, before a login is started, when the page is already
   * full. A reconnect of an existing account is checked again (and allowed) at
   * `connect`, which is the authoritative check.
   */
  async assertCanStartConnect(input: {
    workspaceId: string
    channelId: string
    reconnect: boolean
  }): Promise<FacebookHelperPage> {
    const page = await this.requirePage(input)
    if (input.reconnect) {
      return page
    }
    const total = await facebookPageHelperAccountRepository.countByInbox(
      page.inboxId,
    )
    if (total >= FACEBOOK_PAGE_HELPER_ACCOUNT_LIMIT) {
      throw helperLimitReached()
    }
    return page
  }

  /**
   * Stores the page token a helper user's own login returned. The caller has
   * already read it from that user's page list for `pageId`. A reconnect of a
   * user the page already has refreshes its token and never counts toward the
   * limit; a new user is refused once the page is full. The count and insert
   * run under a lock on the page row, so two connects at once cannot both take
   * the last place.
   */
  async connect(input: {
    workspaceId: string
    channelId: string
    pageId: string
    facebookUserId: string
    facebookUserName: string
    pageAccessToken: string
  }): Promise<FacebookPageHelperAccountView> {
    const { row, reconnected } = await db.transaction(async (tx) => {
      const page = await facebookPageHelperAccountRepository.lockPage(
        { workspaceId: input.workspaceId, integrationId: input.channelId },
        tx,
      )
      if (!page) {
        throw notFoundException("Messenger channel not found")
      }
      return await storeHelperInTx(tx, page, input)
    })
    await this.auditStored(input, reconnected, "")
    return toView(row)
  }

  /**
   * `connect` through an invite link: the invite is spent in the same
   * transaction that stores the account, so a link adds at most one account
   * and a failed store leaves it usable. The page comes from the invite, never
   * from the caller.
   */
  async connectViaInvite(input: {
    inviteId: string
    pageId: string
    facebookUserId: string
    facebookUserName: string
    pageAccessToken: string
  }): Promise<FacebookPageHelperAccountView & { workspaceId: string }> {
    const now = new Date()
    const { row, reconnected, workspaceId } = await db.transaction(
      async (tx) => {
        const invite = await facebookPageHelperInviteRepository.findUsableById(
          { id: input.inviteId, now },
          tx,
        )
        if (!invite) {
          throw inviteUnusable()
        }
        const page = await facebookPageHelperAccountRepository.lockPageByInbox(
          { workspaceId: invite.workspaceId, inboxId: invite.inboxId },
          tx,
        )
        if (!page) {
          throw notFoundException("Messenger channel not found")
        }
        const stored = await storeHelperInTx(tx, page, input)
        const spent = await facebookPageHelperInviteRepository.consume(
          { id: invite.id, facebookUserId: input.facebookUserId, now },
          tx,
        )
        if (!spent) {
          throw inviteUnusable()
        }
        return { ...stored, workspaceId: invite.workspaceId }
      },
    )
    // The caller wraps this in `withAuditContext` for the invite's workspace:
    // the person following the link may have no ChatbotX session.
    await this.auditStored(input, reconnected, " through an invite link")
    return { ...toView(row), workspaceId }
  }

  private auditStored(
    input: { facebookUserName: string; pageId: string },
    reconnected: boolean,
    suffix: string,
  ) {
    return this.audit(
      reconnected ? "update" : "create",
      `${reconnected ? "reconnected" : "added"} comment helper account ${input.facebookUserName} on page ${input.pageId}${suffix}`,
    )
  }

  /**
   * A one-use, one-day link that lets someone outside the workspace add their
   * Facebook account as a helper of this page. The raw token is returned once
   * and only its hash is kept. Refused when the page is already full.
   */
  async createInvite(input: {
    workspaceId: string
    channelId: string
  }): Promise<{ invite: FacebookPageHelperInviteView; token: string }> {
    const page = await this.assertCanStartConnect({
      ...input,
      reconnect: false,
    })
    const token = generateInviteToken()
    const row = await facebookPageHelperInviteRepository.create({
      id: createId(),
      workspaceId: input.workspaceId,
      inboxId: page.inboxId,
      tokenHash: await hashInviteToken(token),
      expiresAt: new Date(Date.now() + FACEBOOK_PAGE_HELPER_INVITE_TTL_MS),
    })
    await this.audit(
      "create",
      `created a comment helper invite link for page ${page.pageId}`,
    )
    return { invite: toInviteView(row), token }
  }

  /** The page's invite links that can still be used. */
  async listInvites(input: {
    workspaceId: string
    channelId: string
  }): Promise<FacebookPageHelperInviteView[]> {
    const page = await this.requirePage(input)
    const rows = await facebookPageHelperInviteRepository.listUsable({
      workspaceId: input.workspaceId,
      inboxId: page.inboxId,
      now: new Date(),
    })
    return rows.map(toInviteView)
  }

  async revokeInvite(input: {
    workspaceId: string
    channelId: string
    id: string
  }): Promise<void> {
    const page = await this.requirePage(input)
    const revoked = await facebookPageHelperInviteRepository.revoke({
      workspaceId: input.workspaceId,
      inboxId: page.inboxId,
      id: input.id,
      now: new Date(),
    })
    if (!revoked) {
      throw notFoundException("Invite link not found or no longer usable")
    }
    await this.audit(
      "delete",
      `revoked a comment helper invite link for page ${page.pageId}`,
    )
  }

  /**
   * The invite behind a link token and its page, while it can still be used;
   * `null` for an unknown, used, revoked or expired link.
   */
  async findUsableInvite(token: string): Promise<{
    invite: FacebookPageHelperInviteView
    page: FacebookHelperPage
  } | null> {
    if (!INVITE_TOKEN_PATTERN.test(token)) {
      return null
    }
    const invite =
      await facebookPageHelperInviteRepository.findUsableByTokenHash({
        tokenHash: await hashInviteToken(token),
        now: new Date(),
      })
    if (!invite) {
      return null
    }
    const page = await facebookPageHelperAccountRepository.findPageByInbox({
      workspaceId: invite.workspaceId,
      inboxId: invite.inboxId,
    })
    return page ? { invite: toInviteView(invite), page } : null
  }

  /** `findUsableInvite` by invite id, for the OAuth callback. */
  async findUsableInviteById(inviteId: string): Promise<{
    invite: FacebookPageHelperInviteView
    page: FacebookHelperPage
  } | null> {
    const invite = await facebookPageHelperInviteRepository.findUsableById({
      id: inviteId,
      now: new Date(),
    })
    if (!invite) {
      return null
    }
    const page = await facebookPageHelperAccountRepository.findPageByInbox({
      workspaceId: invite.workspaceId,
      inboxId: invite.inboxId,
    })
    return page ? { invite: toInviteView(invite), page } : null
  }

  async remove(input: {
    workspaceId: string
    channelId: string
    id: string
  }): Promise<void> {
    const page = await this.requirePage(input)
    const removed = await facebookPageHelperAccountRepository.delete({
      workspaceId: input.workspaceId,
      inboxId: page.inboxId,
      id: input.id,
    })
    if (!removed) {
      throw notFoundException("Helper account not found")
    }
    await this.audit(
      "delete",
      `removed comment helper account ${removed.facebookUserName} from page ${removed.pageId}`,
    )
  }

  async updateSettings(input: {
    workspaceId: string
    channelId: string
    patch: Partial<FacebookPageHelperSettings>
  }): Promise<FacebookPageHelperSettings> {
    const page = await facebookPageHelperAccountRepository.updateSettings({
      workspaceId: input.workspaceId,
      integrationId: input.channelId,
      patch: input.patch,
    })
    if (!page) {
      throw notFoundException("Messenger channel not found")
    }
    await this.audit(
      "update",
      `changed comment helper account settings of page ${page.pageId}`,
    )
    return toSettings(page)
  }

  /**
   * The page's switches for a send, without a workspace check: the worker
   * already resolved the inbox from the conversation it is sending in.
   */
  findSendSettings(input: {
    workspaceId: string
    inboxId: string
  }): Promise<FacebookHelperPage | null> {
    return facebookPageHelperAccountRepository.findPageByInbox(input)
  }

  /**
   * The next helper account to send with (used longest ago), skipping the ones
   * this send already tried. A row whose token no longer decrypts is marked
   * `revoked` and the next one is tried.
   */
  async pickForSend(input: {
    inboxId: string
    excludeIds: string[]
  }): Promise<PickedFacebookHelper | null> {
    const excludeIds = [...input.excludeIds]
    for (;;) {
      const row = await facebookPageHelperAccountRepository.pickNext({
        inboxId: input.inboxId,
        now: new Date(),
        excludeIds,
      })
      if (!row) {
        return null
      }
      try {
        const { accessToken } = await encryptUtils.decryptObject(
          row.auth,
          storedTokenSchema,
          tokenAad(row.inboxId, row.facebookUserId),
        )
        return { id: row.id, facebookUserId: row.facebookUserId, accessToken }
      } catch {
        await facebookPageHelperAccountRepository.markFailure({
          id: row.id,
          status: "revoked",
          cooldownUntil: null,
          lastError: "Stored token could not be read; reconnect this account",
        })
        excludeIds.push(row.id)
      }
    }
  }

  /** Rests or retires a helper account after Facebook refused its call. */
  async reportFailure(input: {
    id: string
    status: Exclude<FacebookPageHelperAccountStatus, "active">
    message: string
  }): Promise<void> {
    await facebookPageHelperAccountRepository.markFailure({
      id: input.id,
      status: input.status,
      cooldownUntil:
        input.status === "cooling"
          ? new Date(Date.now() + FACEBOOK_PAGE_HELPER_COOLDOWN_MS)
          : null,
      lastError: input.message.slice(0, 500),
    })
  }
}

export const facebookPageHelperAccountService =
  new FacebookPageHelperAccountService()
