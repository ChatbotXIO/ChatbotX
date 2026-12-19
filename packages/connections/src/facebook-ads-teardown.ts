import type { ConnectionTeardownHook } from "@chatbotx.io/business/connection"
import { integrationFacebookAdsService } from "@chatbotx.io/business/integration-facebook-ads/service"
import { integrationFacebookAdsRepository } from "@chatbotx.io/database/repositories"

type DeletedRow = Awaited<
  ReturnType<typeof integrationFacebookAdsRepository.deleteForWorkspace>
>

/**
 * Generic disconnect of the workspace's Meta Ads connection. The row is deleted
 * in the engine's transaction (its own parent delete then finds nothing), and
 * once that has committed only `ads_management` / `ads_read` of the deleted row
 * are released, when no other stored connection of that Facebook user needs
 * them. A reconnect just before the delete is therefore never released with the
 * previous user's token. The dedicated action and the workspace reporting route
 * go through `integrationFacebookAdsService.revokeAndDisconnect`.
 */
export const facebookAdsConnectionTeardownHook: ConnectionTeardownHook = ({
  connection,
}) => {
  let deleted: DeletedRow = null
  return Promise.resolve({
    remoteErrors: [],
    skipGenericRemoteTeardown: false,
    withinTransaction: async (tx) => {
      deleted = await integrationFacebookAdsRepository.deleteForWorkspace(
        connection.workspaceId,
        tx,
      )
    },
    afterCommit: async () => {
      if (deleted) {
        await integrationFacebookAdsService.releaseDeleted(deleted)
      }
    },
  })
}
