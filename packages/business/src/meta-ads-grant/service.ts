import {
  type IsAdsGrantHeldElsewhereInput,
  metaAdsGrantRepository,
} from "@chatbotx.io/database/repositories"
import {
  FACEBOOK_ADS_REVOCABLE_PERMISSIONS,
  FacebookAdsException,
  GRAPH_ERROR_CODE_INVALID_TOKEN,
  getGraphErrorCode,
  revokePermission,
} from "@chatbotx.io/integration-facebook-ads"
import { decryptFacebookAdsAuth } from "../integration-facebook-ads/connection-handle"
import { logger } from "../logger"

export type ReleaseAdsPermissionsInput = {
  /** The Facebook user the token belongs to; null when it was never resolved. */
  facebookUserId: string | null
  /** The connection's stored (encrypted) `auth`: only read when the revoke is going to happen. */
  auth: unknown
  /** The connection being removed (already deleted by the caller). */
  exclude: IsAdsGrantHeldElsewhereInput["exclude"]
}

/**
 * Meta ads permissions belong to a Facebook user, not to one connection: the
 * same user can hold several stored connections (workspace Ads, each
 * Click-to-Message channel, Marketing Messages, Lead Ads). Revoking is
 * therefore decided here, after the caller's own row is gone, and only for
 * `ads_management` / `ads_read` - never the whole app, whose page and
 * messaging scopes other flows still use.
 */
class MetaAdsGrantService {
  /**
   * Best-effort: revokes `ads_management` then `ads_read` unless the user is
   * unknown or another stored connection still needs them. Never throws (an
   * unreadable `auth` included); the caller has already deleted its row.
   */
  async releaseAdsPermissionsIfUnused(
    input: ReleaseAdsPermissionsInput,
  ): Promise<void> {
    const { facebookUserId, exclude } = input
    try {
      if (!facebookUserId) {
        logger.info(
          { exclude },
          "Meta ads permissions kept: the Facebook user of the connection is unknown",
        )
        return
      }
      const held = await metaAdsGrantRepository.isAdsGrantHeldElsewhere({
        facebookUserId,
        exclude,
      })
      if (held) {
        logger.info(
          { exclude },
          "Meta ads permissions kept: another connection still uses them",
        )
        return
      }
      const { accessToken } = await decryptFacebookAdsAuth(input.auth)
      for (const permission of FACEBOOK_ADS_REVOCABLE_PERMISSIONS) {
        try {
          await revokePermission(accessToken, permission)
        } catch (err) {
          if (getGraphErrorCode(err) === GRAPH_ERROR_CODE_INVALID_TOKEN) {
            logger.info(
              { exclude },
              "Meta ads permissions already gone: the token is no longer valid",
            )
            return
          }
          this.logFailure(err, permission, exclude)
        }
      }
    } catch (err) {
      logger.error({ err, exclude }, "Unable to release Meta ads permissions")
    }
  }

  private logFailure(
    err: unknown,
    permission: string,
    exclude: ReleaseAdsPermissionsInput["exclude"],
  ): void {
    const context = { err, permission, exclude }
    if (err instanceof FacebookAdsException) {
      logger.warn(context, "Meta rejected the permission revoke")
      return
    }
    logger.error(context, "Unexpected failure revoking a Meta permission")
  }
}

export const metaAdsGrantService = new MetaAdsGrantService()
