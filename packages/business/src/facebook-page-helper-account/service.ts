import { db } from "@chatbotx.io/database/client"
import {
  FACEBOOK_PAGE_HELPER_ACCOUNT_LIMIT,
  FACEBOOK_PAGE_HELPER_COOLDOWN_MS,
  type FacebookPageHelperAccountStatus,
} from "@chatbotx.io/database/partials"
import {
  type FacebookHelperPage,
  type FacebookPageHelperSettings,
  facebookPageHelperAccountRepository,
} from "@chatbotx.io/database/repositories"
import type { FacebookPageHelperAccountModel } from "@chatbotx.io/database/types"
import { type EncryptedData, encryptUtils } from "@chatbotx.io/encryption"
import { ChannelErrorCategory } from "@chatbotx.io/sdk"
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

/** Facebook "temporarily blocked for policy violations": rest, do not drop. */
const TEMPORARILY_BLOCKED_CODE = 368

/**
 * What a failed Graph call says about the helper account that made it, or
 * `null` when the failure is about the request (bad payload, deleted comment,
 * network) and another account would fail the same way.
 *
 * Only these outcomes may be retried with another account: each is Facebook
 * refusing the call, so the reply was not posted.
 */
export function classifyHelperFailure(error: {
  category?: string
  code?: string | number
}): Exclude<FacebookPageHelperAccountStatus, "active"> | null {
  if (Number(error.code) === TEMPORARILY_BLOCKED_CODE) {
    return "cooling"
  }
  switch (error.category) {
    case ChannelErrorCategory.AUTH_FAILED:
      return "revoked"
    case ChannelErrorCategory.RATE_LIMITED:
      return "cooling"
    case ChannelErrorCategory.PERMISSION_DENIED:
      return "error"
    default:
      return null
  }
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
      if (page.pageId !== input.pageId) {
        throw new ChatbotXException(
          "This Facebook account's token is for another page",
          "helperAccountWrongPage",
        )
      }
      const existing =
        await facebookPageHelperAccountRepository.findByFacebookUser(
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
      const stored = await facebookPageHelperAccountRepository.upsert(
        {
          id: createId(),
          workspaceId: input.workspaceId,
          inboxId: page.inboxId,
          pageId: page.pageId,
          facebookUserId: input.facebookUserId,
          facebookUserName: input.facebookUserName,
          auth,
          tokenExpiresAt: null,
        },
        tx,
      )
      return { row: stored, reconnected: Boolean(existing) }
    })
    await this.audit(
      reconnected ? "update" : "create",
      `${reconnected ? "reconnected" : "added"} comment helper account ${input.facebookUserName} on page ${input.pageId}`,
    )
    return toView(row)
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
