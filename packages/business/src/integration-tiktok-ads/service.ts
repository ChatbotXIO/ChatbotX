import {
  type DatabaseClient,
  isDatabaseError,
} from "@chatbotx.io/database/client"
import { integrationTiktokAdsRepository } from "@chatbotx.io/database/repositories"
import type { TiktokAdsAdvertiser } from "@chatbotx.io/database/schema"
import type { IntegrationTiktokAdsModel } from "@chatbotx.io/database/types"
import { encryptedDataSchema, encryptUtils } from "@chatbotx.io/encryption"
import {
  revokeAccessToken,
  type TiktokAdsAuthValue,
  tiktokAdsAuthSchema,
} from "@chatbotx.io/integration-tiktok-ads"
import { requestRediscoveryAfterChange } from "../ads-sync/rediscovery"
import { BaseService } from "../base.service"
import { resolveCredentialOwnerIdForWorkspace } from "../google-ads/owner"
import { logger } from "../logger"
import { platformCredentialService } from "../platform-credential/service"

const WORKSPACE_UNIQUE_CONSTRAINT = "IntegrationTiktokAds_workspaceId_key"

const isWorkspaceUniqueViolation = (error: unknown): boolean =>
  isDatabaseError(error) &&
  error.cause.code === "23505" &&
  "constraint" in error.cause &&
  error.cause.constraint === WORKSPACE_UNIQUE_CONSTRAINT

type TiktokAdsGrantInput = {
  workspaceId: string
  auth: TiktokAdsAuthValue
  scopes: number[]
  advertisers: TiktokAdsAdvertiser[]
}

class IntegrationTiktokAdsService extends BaseService {
  findByWorkspaceId(workspaceId: string) {
    return integrationTiktokAdsRepository.findByWorkspaceId(workspaceId)
  }

  /**
   * The workspace's connection with its decrypted token and the TikTok app
   * whose rate limits its report reads count against. The token never leaves
   * the caller (never logged, never returned to a client). `unreadable`: the
   * stored token cannot be decrypted, so only a reconnect helps.
   */
  /** The connection's own id (the authorization id the inventory stores), even when its token is unreadable; null when not connected. */
  async findConnectionId(workspaceId: string): Promise<string | null> {
    const row =
      await integrationTiktokAdsRepository.findByWorkspaceId(workspaceId)
    return row?.id ?? null
  }

  async readReportingAccess(workspaceId: string): Promise<
    | {
        kind: "connected"
        row: IntegrationTiktokAdsModel
        accessToken: string
        appId: string
        /** The app secret: TikTok's advertiser listing needs it (never logged, never returned to a client). */
        secret: string
      }
    | { kind: "notConnected" | "unreadable" | "credentialMissing" }
  > {
    const row =
      await integrationTiktokAdsRepository.findByWorkspaceId(workspaceId)
    if (!row) {
      return { kind: "notConnected" }
    }
    let accessToken: string
    try {
      const auth = await encryptUtils.decryptObject(
        encryptedDataSchema.parse(row.auth),
        tiktokAdsAuthSchema,
      )
      accessToken = auth.accessToken
    } catch (err) {
      logger.warn({ err, workspaceId }, "TikTok Ads stored token unreadable")
      return { kind: "unreadable" }
    }
    const credential = await platformCredentialService.resolveForOwner({
      ownerId: await resolveCredentialOwnerIdForWorkspace(workspaceId),
      type: "tiktokAds",
    })
    if (!credential) {
      return { kind: "credentialMissing" }
    }
    return {
      kind: "connected",
      row,
      accessToken,
      appId: credential.config.appId,
      secret: credential.config.secret,
    }
  }

  /**
   * Stores the advertisers a fresh listing of one grant's token found (a
   * rediscovery), so reports and the connection card use the same list; false
   * when that grant was replaced or removed meanwhile (nothing is written).
   */
  async replaceAdvertisersOfGrant(
    input: Parameters<
      typeof integrationTiktokAdsRepository.updateAdvertisersOfGrant
    >[0],
    tx?: DatabaseClient,
  ): Promise<boolean> {
    return await integrationTiktokAdsRepository.updateAdvertisersOfGrant(
      input,
      tx,
    )
  }

  /**
   * Connects or reconnects the workspace's TikTok Ads authorization. A
   * reconnect replaces the token, scopes and advertisers, and revokes the
   * replaced token at TikTok (best effort), since TikTok tokens never expire.
   */
  async upsert(props: TiktokAdsGrantInput): Promise<void> {
    const values = {
      auth: await encryptUtils.encryptObject(props.auth),
      scopes: props.scopes,
      advertisers: props.advertisers,
    }

    const updateExisting = async (): Promise<boolean> => {
      const replaced =
        await integrationTiktokAdsRepository.replaceGrantForWorkspace(
          props.workspaceId,
          values,
        )
      if (!replaced) {
        return false
      }
      await this.audit(
        "update",
        "updated the TikTok Ads integration configuration",
      )
      await this.revokeBestEffort(
        props.workspaceId,
        replaced.previousAuth,
        props.auth.accessToken,
      )
      return true
    }

    if (await updateExisting()) {
      await requestRediscoveryAfterChange(props.workspaceId)
      return
    }

    try {
      await integrationTiktokAdsRepository.insertForWorkspace(
        props.workspaceId,
        values,
      )
      await this.audit("connect", "connected a new TikTok Ads integration")
    } catch (error) {
      // A concurrent connect won: this grant is the newer one, so it replaces.
      if (!(isWorkspaceUniqueViolation(error) && (await updateExisting()))) {
        throw error
      }
    }
    await requestRediscoveryAfterChange(props.workspaceId)
  }

  /**
   * Deletes the connection (one `DELETE ... RETURNING`, so the token revoked is
   * the one of the row that was deleted), then revokes that token at TikTok.
   * Idempotent; a failed revoke is logged and never undoes or blocks the delete.
   */
  async disconnect(workspaceId: string): Promise<void> {
    const row =
      await integrationTiktokAdsRepository.deleteForWorkspace(workspaceId)
    if (!row) {
      return
    }
    await this.audit("disconnect", "disconnected the TikTok Ads integration")
    await this.revokeBestEffort(workspaceId, row.auth)
  }

  /**
   * Revokes a token the exchange returned but the callback could not store. A
   * reconnect can return the token already stored, and a store can fail after
   * its row committed, so the token is revoked only when the workspace's stored
   * row is not it. A row that cannot be read or decrypted revokes nothing.
   */
  async discardUnstoredGrant(props: {
    workspaceId: string
    accessToken: string
  }): Promise<void> {
    try {
      const row = await integrationTiktokAdsRepository.findByWorkspaceId(
        props.workspaceId,
      )
      if (row) {
        const stored = await encryptUtils.decryptObject(
          encryptedDataSchema.parse(row.auth),
          tiktokAdsAuthSchema,
        )
        if (stored.accessToken === props.accessToken) {
          return
        }
      }
    } catch (err) {
      logger.warn(
        { err, workspaceId: props.workspaceId },
        "TikTok Ads grant not discarded: stored token unreadable",
      )
      return
    }
    await this.revokeToken(props.workspaceId, props.accessToken)
  }

  private async revokeBestEffort(
    workspaceId: string,
    storedAuth: unknown,
    /** A token to keep: a reconnect that returned the same token revokes nothing. */
    keepAccessToken?: string,
  ): Promise<void> {
    try {
      const auth = await encryptUtils.decryptObject(
        encryptedDataSchema.parse(storedAuth),
        tiktokAdsAuthSchema,
      )
      if (auth.accessToken !== keepAccessToken) {
        await this.revokeToken(workspaceId, auth.accessToken)
      }
    } catch (err) {
      logger.warn({ err, workspaceId }, "TikTok Ads token revoke failed")
    }
  }

  private async revokeToken(
    workspaceId: string,
    accessToken: string,
  ): Promise<void> {
    try {
      const credential = await platformCredentialService.resolveForOwner({
        ownerId: await resolveCredentialOwnerIdForWorkspace(workspaceId),
        type: "tiktokAds",
      })
      if (!credential) {
        logger.warn(
          { workspaceId },
          "TikTok Ads token not revoked: no platform credential",
        )
        return
      }
      await revokeAccessToken(
        {
          appId: credential.config.appId,
          secret: credential.config.secret,
        },
        accessToken,
      )
    } catch (err) {
      logger.warn({ err, workspaceId }, "TikTok Ads token revoke failed")
    }
  }
}

export const integrationTiktokAdsService = new IntegrationTiktokAdsService()
