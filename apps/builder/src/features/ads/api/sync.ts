import {
  adsSyncService,
  MANUAL_REDISCOVERY_COOLDOWN_MS,
} from "@chatbotx.io/business/ads-sync"
import {
  rediscoverAdAccountsResultSchema,
  syncAdAccountInputSchema,
  syncHealthAccountsInputSchema,
  syncHealthAccountsSchema,
  syncHealthInputSchema,
  syncHealthSchema,
  syncJobSchema,
} from "@chatbotx.io/business/ads-sync/schema"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import {
  workspaceAdsReadMiddleware,
  workspaceAuthorizedMidddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  rediscoverAdAccountsErrors,
  syncAdAccountErrors,
} from "../lib/sync-error-sets"

type WorkspaceInput = { workspaceId: string }
const workspaceIdOf = (input: WorkspaceInput) => input.workspaceId

/** Builder twins of `ads.syncAdAccount`, `ads.rediscoverAdAccounts`, `ads.getSyncHealth` and `ads.listSyncHealthAccounts` (`public-sync.ts`): the same `adsSyncService` calls. */
export const adsSyncAPI = {
  syncAdAccount: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/ad-accounts/sync",
      summary: "Sync ad account now",
      tags: ["Ads"],
    })
    .input(syncAdAccountInputSchema.extend(withWorkspaceIdSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(syncJobSchema)
    .errors(syncAdAccountErrors)
    .handler(({ context, input }) =>
      adsSyncService.requestSync({
        workspaceId: input.workspaceId,
        network: input.network,
        adAccountId: input.adAccountId,
        requestedBy: context.user?.id ?? null,
      }),
    ),

  rediscoverAdAccounts: authorizedAPI
    .route({
      method: "POST",
      path: "/workspaces/{workspaceId}/ads/ad-accounts/rediscover",
      summary: "Rediscover ad accounts",
      tags: ["Ads"],
    })
    .input(withWorkspaceIdSchema.extend({}))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspacePermissionMiddleware("ads"), workspaceIdOf)
    .output(rediscoverAdAccountsResultSchema)
    .errors(rediscoverAdAccountsErrors)
    .handler(({ input }) =>
      adsSyncService.requestRediscovery({
        workspaceId: input.workspaceId,
        cooldownMs: MANUAL_REDISCOVERY_COOLDOWN_MS,
      }),
    ),

  getSyncHealth: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/sync-health",
      summary: "Get ad sync health",
      tags: ["Ads"],
    })
    .input(withWorkspaceIdSchema.extend(syncHealthInputSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(syncHealthSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ input }) =>
      adsSyncService.getSyncHealth(
        input.workspaceId,
        new Date(),
        input.accountsPerNetwork,
      ),
    ),

  listSyncHealthAccounts: authorizedAPI
    .route({
      method: "GET",
      path: "/workspaces/{workspaceId}/ads/sync-health/accounts",
      summary: "List ad sync health of accounts",
      tags: ["Ads"],
    })
    .input(withWorkspaceIdSchema.extend(syncHealthAccountsInputSchema.shape))
    .use(workspaceAuthorizedMidddleware, workspaceIdOf)
    .use(workspaceAdsReadMiddleware, workspaceIdOf)
    .output(syncHealthAccountsSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ input }) =>
      adsSyncService.listSyncHealthAccounts({
        workspaceId: input.workspaceId,
        network: input.network,
        cursor: input.cursor,
        limit: input.limit,
      }),
    ),
}
