import { integrationInstagramRepository } from "@chatbotx.io/database/repositories"
import { z } from "zod"
import { isFacebookLoginIntegration } from "../instagram-login"
import { resolveCapiAccessToken } from "../token"
import type { CapiReadinessAdapter } from "./types"

const instagramAuthForCapiSchema = z.object({
  tokens: z.object({
    accessToken: z.string().min(1),
  }),
})

function assertFacebookLoginIntegration(
  input: Parameters<typeof isFacebookLoginIntegration>[0],
) {
  if (!isFacebookLoginIntegration(input)) {
    throw new Error(
      "Instagram Business Login integrations do not support Meta CAPI",
    )
  }
}

export const instagramCapiReadinessAdapter: CapiReadinessAdapter<"instagram"> =
  {
    assertSupported: assertFacebookLoginIntegration,
    async buildDatasetProvisionInput(integration) {
      assertFacebookLoginIntegration(integration)
      const auth = await resolveCapiAccessToken(integration)

      return {
        accessToken: auth.accessToken,
        resourceId: integration.igId,
        resourceName: integration.name,
      }
    },
    buildScopeCheckInput(integration) {
      assertFacebookLoginIntegration(integration)
      const auth = instagramAuthForCapiSchema.parse(integration.auth)

      return {
        accessToken: auth.tokens.accessToken,
        resourceId: integration.igId,
      }
    },
    resolveCapiAccessToken,
    resolveCapiScopeState: (integration) => Promise.resolve(integration),
    async claimCapiScopeCacheRefresh({ integration, ...input }, tx) {
      const claimed =
        await integrationInstagramRepository.claimCapiScopeCacheRefresh(
          input,
          tx,
        )
      return claimed
        ? {
            integration: claimed,
            restore: {
              ...input,
              hasCapiScope: integration.hasCapiScope,
              capiScopeCheckedAt: input.expectedCapiScopeCheckedAt,
              expectedCapiScopeCheckedAt: input.capiScopeCheckedAt,
              claimToken: undefined,
            },
          }
        : null
    },
    restoreCapiScopeCache: ({ claimToken: _, ...input }, tx) =>
      integrationInstagramRepository.updateCapiScopeCache(input, tx),
    findWorkspaceIntegration: (input, tx) =>
      integrationInstagramRepository.findWorkspaceIntegration(input, tx),
    updateCapiScopeCache: (input, tx) =>
      integrationInstagramRepository.updateCapiScopeCache(input, tx),
    updateDatasetIdIfNull: (input, tx) =>
      integrationInstagramRepository.updateDatasetIdIfNull(input, tx),
    updateDatasetId: (input, tx) =>
      integrationInstagramRepository.updateDatasetId(input, tx),
    updateCapiTestEventCode: (input, tx) =>
      integrationInstagramRepository.updateCapiTestEventCode(input, tx),
    connectCustomCapi: (input, tx) =>
      integrationInstagramRepository.connectCustomCapi(input, tx),
    clearCapiDisconnectedAt: (input, tx) =>
      integrationInstagramRepository.clearCapiDisconnectedAt(input, tx),
    setCapiDisconnectedAt: (input, tx) =>
      integrationInstagramRepository.setCapiDisconnectedAt(input, tx),
  } satisfies CapiReadinessAdapter<"instagram">
