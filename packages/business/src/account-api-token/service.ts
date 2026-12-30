import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import {
  type AccountApiTokenScope,
  MAX_ACCOUNT_API_TOKENS,
  type TokenHash,
  type WorkspaceApiTokenPermission,
} from "@chatbotx.io/database/partials"
import {
  accountApiTokenRepository,
  connectLinkBundleRepository,
} from "@chatbotx.io/database/repositories"
import type { AccountApiTokenModel } from "@chatbotx.io/database/types"
import { withCache } from "@chatbotx.io/redis"
import { BaseService } from "../base.service"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { accountCredentialId } from "./credential-id"

/**
 * Worst-case window a revoked token keeps authenticating (at most this long) if the tag
 * invalidation below is lost. Negative lookups are never cached.
 */
const ACCOUNT_API_TOKEN_CACHE_TTL_SECONDS = 30

export const accountApiTokenCacheTag = (userId: string) =>
  `account-api-tokens:${userId}`

class AccountApiTokenService extends BaseService {
  async findByTokenHash(props: {
    tokenHash: TokenHash
  }): Promise<AccountApiTokenModel | undefined> {
    return await withCache(
      `account-api-tokens:hash:${props.tokenHash}`,
      async () =>
        await accountApiTokenRepository.findByTokenHash(props.tokenHash),
      {
        ttl: ACCOUNT_API_TOKEN_CACHE_TTL_SECONDS,
        dynamicTags: (result) =>
          result ? [accountApiTokenCacheTag(result.userId)] : undefined,
      },
    )
  }

  async listTokens(props: { userId: string }): Promise<AccountApiTokenModel[]> {
    return await accountApiTokenRepository.listByUserId(props.userId)
  }

  async createToken(props: {
    userId: string
    name: string
    permission: WorkspaceApiTokenPermission
    tokenHash: TokenHash
    tokenPrefix: string
    scopes: AccountApiTokenScope[]
    expiresAt?: Date | null
  }): Promise<AccountApiTokenModel> {
    if (props.scopes.length === 0) {
      throw new ChatbotXException(
        "An account API token needs at least one scope.",
        "validation",
        400,
      )
    }
    const token = await db.transaction(async (tx: DatabaseClient) => {
      // Advisory lock before the count: READ COMMITTED alone lets two
      // concurrent creates both read count=9 and breach the cap.
      await accountApiTokenRepository.lockUserTokens(props.userId, tx)
      const count = await accountApiTokenRepository.countByUserId(
        props.userId,
        tx,
      )
      if (count >= MAX_ACCOUNT_API_TOKENS) {
        throw new ChatbotXException(
          `Account has reached the maximum of ${MAX_ACCOUNT_API_TOKENS} API tokens`,
          "accountApiTokenLimitReached",
        )
      }
      return await accountApiTokenRepository.insert(
        { ...props, scopes: [...new Set(props.scopes)] },
        tx,
      )
    })
    try {
      await this.audit(
        "create",
        `created account API token "${props.name}" (${props.permission}, scopes: ${token.scopes.join(",")})`,
      )
    } catch (err) {
      logger.warn(
        { err, userId: props.userId, tokenId: token.id },
        "Failed to record audit log for account API token creation",
      )
    }
    return token
  }

  async deleteToken(props: { userId: string; id: string }): Promise<boolean> {
    // One transaction: if the token's outstanding links (up to 30 days) cannot
    // be revoked, the token is not deleted either, so a compromised agency
    // token never ends up gone while its links stay usable.
    const deleted = await db.transaction(async (tx: DatabaseClient) => {
      const removed = await accountApiTokenRepository.deleteByIdForUser(
        props,
        tx,
      )
      if (removed) {
        const issuerCredentialId = accountCredentialId(props.id)
        // Standing links first, then the single-account ones (the repository
        // keeps that lock order).
        await connectLinkBundleRepository.revokeByIssuerCredential(
          { issuerCredentialId },
          tx,
        )
      }
      return removed
    })
    if (deleted) {
      await this.invalidateForUser(props.userId)
      try {
        await this.audit("delete", `deleted account API token "${props.id}"`)
      } catch (err) {
        logger.warn(
          { err, userId: props.userId, id: props.id },
          "Failed to record audit log for account API token deletion",
        )
      }
    }
    return deleted
  }

  /** Every token of the user, with the connect links they issued. */
  async deleteAllForUser(props: { userId: string }): Promise<void> {
    const deletedIds = await db.transaction(async (tx: DatabaseClient) => {
      const ids = await accountApiTokenRepository.deleteAllForUser(
        props.userId,
        tx,
      )
      for (const id of ids) {
        await connectLinkBundleRepository.revokeByIssuerCredential(
          { issuerCredentialId: accountCredentialId(id) },
          tx,
        )
      }
      return ids
    })
    if (deletedIds.length > 0) {
      await this.invalidateForUser(props.userId)
    }
  }

  /** Best-effort: a Redis failure must not fail a committed revoke; the TTL bounds staleness. */
  async invalidateForUser(userId: string): Promise<void> {
    try {
      await this.invalidateCacheTags(accountApiTokenCacheTag(userId))
    } catch (err) {
      logger.warn(
        { err, userId },
        "Failed to invalidate account API token cache; revoke still applied",
      )
    }
  }

  async touchLastUsed(id: string): Promise<void> {
    try {
      await accountApiTokenRepository.touchLastUsed(id)
    } catch (err) {
      logger.warn({ err, id }, "Failed to record account API token usage")
    }
  }
}

export const accountApiTokenService = new AccountApiTokenService()
