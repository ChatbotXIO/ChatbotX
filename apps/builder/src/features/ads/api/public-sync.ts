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
  syncJobIdInputSchema,
  syncJobSchema,
} from "@chatbotx.io/business/ads-sync/schema"
import { z } from "zod"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  cancelSyncJobErrors,
  rediscoverAdAccountsErrors,
  syncAdAccountErrors,
  syncJobErrors,
} from "../lib/sync-error-sets"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")
/** Starting or cancelling a sync is administration: its own scope, so a reporting token cannot. */
const adminTokenAuthAPI = workspaceTokenAuthAPIForScope("adsAdmin")

const SYNC_JOB_POLLING_NOTE =
  "The sync runs in the background: poll `ads.getSyncJob` with the returned `id` (jobs are kept for 7 days). Send an `Idempotency-Key` header to make a retry return the same job; the same key with another body is a 422 `idempotencyKeyReused`. An account is asked for again only after a 5 minute cooldown (`adsSyncCooldown`, with `retryAfterSeconds`); while a sync of the account is already queued its job is joined, and while one is running the answer is `adsSyncInProgress` (409) with a retry time."

const SYNC_JOB_EXAMPLE = {
  id: "1234567890123456",
  status: "queued",
  network: "meta",
  adAccountId: "act_1234567890",
  createdAt: "2026-12-25T10:00:00.000Z",
  startedAt: null,
  finishedAt: null,
  errorCategory: null,
  objectCount: null,
} as const

/** `ads.syncAdAccount`, `ads.getSyncJob`, `ads.cancelSyncJob`, `ads.getSyncHealth`, `ads.listSyncHealthAccounts`, `ads.rediscoverAdAccounts`: the builder's twins are in `sync.ts`. */
export const adsSyncPublicRouter = {
  syncAdAccount: adminTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/ad-accounts/sync",
      summary: "Sync ad account now",
      description: `Reads the ad account's campaigns, ad sets and ads from its network (Meta, Google or TikTok) into our own copy now, instead of waiting for the schedule. Only an account the workspace chose and that we hold access to is synced (\`ads.getSyncHealth\` lists them), on a network the workspace has a credential for (its own or the platform's); how often each account syncs follows the network's request budget. ${SYNC_JOB_POLLING_NOTE} Needs a full-access token with the \`adsAdmin\` scope. A plan that has expired refuses it. Reports do not read this copy yet.`,
      successStatus: 202,
      tags: ["Ads"],
    })
    .input(
      syncAdAccountInputSchema.meta({
        examples: [{ network: "meta", adAccountId: "act_1234567890" }],
      }),
    )
    .output(syncJobSchema.meta({ examples: [SYNC_JOB_EXAMPLE] }))
    .errors(syncAdAccountErrors)
    .handler(({ context, input }) =>
      adsSyncService.requestSync({
        workspaceId: context.workspace.id,
        network: input.network,
        adAccountId: input.adAccountId,
        requestedBy: context.apiToken?.id ?? null,
      }),
    ),

  getSyncJob: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/sync-jobs/{jobId}",
      summary: "Get sync job",
      description:
        "The state of a sync started with `ads.syncAdAccount`: `queued`, `running`, then `succeeded`, `failed` (with `errorCategory`) or `cancelled`. Poll it every few seconds; jobs are kept for 7 days.",
      tags: ["Ads"],
    })
    .input(syncJobIdInputSchema)
    .output(syncJobSchema.meta({ examples: [SYNC_JOB_EXAMPLE] }))
    .errors(syncJobErrors)
    .handler(({ context, input }) =>
      adsSyncService.getJob({
        workspaceId: context.workspace.id,
        jobId: input.jobId,
      }),
    ),

  cancelSyncJob: adminTokenAuthAPI
    .route({
      method: "DELETE",
      // Same path as `getSyncJob`: the CLI names the two commands apart (`apps/cli/src/openapi-loader.ts`).
      path: "/v1/ads/sync-jobs/{jobId}",
      summary: "Cancel sync job",
      description:
        "Marks a job that has not finished `cancelled`. A pass already reading the network is allowed to finish its own write (the copy never holds half a pass). A finished job is a 409. Still allowed on a workspace whose plan has expired. Needs a full-access token with the `adsAdmin` scope.",
      tags: ["Ads"],
    })
    .input(syncJobIdInputSchema)
    .output(
      syncJobSchema.meta({
        examples: [{ ...SYNC_JOB_EXAMPLE, status: "cancelled" }],
      }),
    )
    .errors(cancelSyncJobErrors)
    .handler(({ context, input }) =>
      adsSyncService.cancelJob({
        workspaceId: context.workspace.id,
        jobId: input.jobId,
      }),
    ),

  rediscoverAdAccounts: adminTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/ad-accounts/rediscover",
      summary: "Rediscover ad accounts",
      description: `Lists the workspace's ad accounts on every connected network again (new accounts, lost access, a changed selection) and plans their sync again, instead of waiting for the six-hourly listing. Queued, not run inline: a worker starts it within a minute or two; follow it with \`ads.getSyncHealth\` (\`networkStatuses[].discovery\`). A listing already running runs once more when it ends. Asked again within ${MANUAL_REDISCOVERY_COOLDOWN_MS / 60_000} minutes, the answer is \`adsRediscoveryCooldown\` (429) with \`retryAfterSeconds\`. A reconnect and a change of the chosen accounts start it on their own. Needs a full-access token with the \`adsAdmin\` scope.`,
      successStatus: 202,
      tags: ["Ads"],
    })
    .input(z.object({}))
    .output(
      rediscoverAdAccountsResultSchema.meta({
        examples: [
          {
            status: "queued",
            nextAllowedRediscoveryAt: "2026-12-25T10:05:00.000Z",
          },
        ],
      }),
    )
    .errors(rediscoverAdAccountsErrors)
    .handler(({ context }) =>
      adsSyncService.requestRediscovery({
        workspaceId: context.workspace.id,
        cooldownMs: MANUAL_REDISCOVERY_COOLDOWN_MS,
      }),
    ),

  getSyncHealth: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/sync-health",
      summary: "Get ad sync health",
      description:
        "For every ad account we know: when it was last synced (`lastSyncedAt`), when it is next due, how often (`cadenceMinutes`, chosen from the network's request budget: busy accounts sync more often), its `health` (`ok`; `syncing`; `delayed` when a due or requested pass has not started for 10 minutes, a running pass gave no sign of life for 10 minutes, or the last success is more than two periods old; `failing` with `lastErrorCategory`; `incomplete` when the last listing was cut; `waiting` for budget; `notSynced`), where its next pass is (`passStatus`: `queued`, `running`, `postponed` or `idle`) and why it waits (`waitReason`), when a manual sync is accepted again (`nextAllowedSyncAt`) and how many campaigns, ad sets and ads its last pass saw (`lastObjectCount`). `pending` stays true while a sync is queued or running or a job asked with `ads.syncAdAccount` still waits for one. `networkStatuses` gives every network's sync status (`on`, `switchedOff`, `noCredential`) and its account listing (`discovery`: last attempt, failure and whose gate held it, next attempt); `networks` lists the networks this workspace syncs, `enabled: false` means none. A large workspace gets at most `accountsPerNetwork` accounts per network (default 100; `networkStatuses[].accountsTruncated` says when there are more, and `ads.listSyncHealthAccounts` pages through all of them). `delayed` wins over the previous pass's failure, which stays in `lastErrorCategory`. Polling is cheap: no network call, and the rows are shared for a few seconds. `accounts[].insights` is the same for the account's stored daily numbers (spend, impressions and results of the reports), which sync on their own schedule: when they are `delayed` or `failing`, a report says `insights.isDelayed` or reads the network instead.",
      tags: ["Ads"],
    })
    .input(syncHealthInputSchema)
    .output(syncHealthSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      adsSyncService.getSyncHealth(
        context.workspace.id,
        new Date(),
        input.accountsPerNetwork,
      ),
    ),

  listSyncHealthAccounts: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/sync-health/accounts",
      summary: "List ad sync health of accounts",
      description:
        "Every ad account of one network with the same fields as `ads.getSyncHealth`'s `accounts`, a page at a time in a stable order (by our id, not the active-first order of `getSyncHealth`): for a workspace whose network has more accounts than `getSyncHealth` returns (`networkStatuses[].accountsTruncated`). Pass the returned `nextCursor` as `cursor` until it is null. Every lifecycle is returned (`lifecycle`: active, accessLost, notSelected, …); only accounts gone for good are left out. No network call.",
      tags: ["Ads"],
    })
    .input(
      syncHealthAccountsInputSchema.meta({
        examples: [{ network: "meta", limit: 100 }],
      }),
    )
    .output(syncHealthAccountsSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      adsSyncService.listSyncHealthAccounts({
        workspaceId: context.workspace.id,
        network: input.network,
        cursor: input.cursor,
        limit: input.limit,
      }),
    ),
}
