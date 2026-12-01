import { aiProviders } from "@chatbotx.io/ai"
import {
  type AIIntegrationDisplay,
  aiIntegrationService,
  findAIIntegrationForDisplay,
} from "@chatbotx.io/ai/server"
import {
  aiPlatformCredentialService,
  connectionStateService,
  integrationClaudeService,
  integrationDeepSeekService,
  integrationGeminiService,
  integrationMuseService,
  integrationOpenAIService,
  integrationOpenRouterService,
} from "@chatbotx.io/business"
import { notFoundException } from "@chatbotx.io/business/errors"
import { connectionService } from "@chatbotx.io/connections"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
  possibleErrorsOnUpdatingAiProvider,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  type AiProviderPathParam,
  connectAiProviderRequest,
  getAiProviderRequest,
  listAiPlatformProvidersResponse,
  publicAiProviderResource,
  updateAiProviderRequest,
} from "../../schema/ai-provider"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("integrations")

type AiProviderRow = {
  id: string
  model: string
  temperature: number | null
  maxOutputTokens: number
  autoReply: boolean
}

/** Key-free DTO: `hasApiKey` is true only for the workspace's own key. */
const toResource = (row: AIIntegrationDisplay) => ({
  id: row.id,
  model: row.model,
  temperature: row.temperature,
  maxOutputTokens: row.maxOutputTokens,
  autoReply: row.autoReply,
  credentialSource:
    row.credentialSource === "platform"
      ? ("platform" as const)
      : ("own" as const),
  hasApiKey: row.hasOwnKey,
})

const findResourceOrFail = async (
  workspaceId: string,
  provider: AiProviderPathParam,
) => {
  const row = await findAIIntegrationForDisplay({ workspaceId, provider })
  if (!row) {
    throw notFoundException(`${provider} integration not found`)
  }
  return toResource(row)
}

const aiProviderServices = {
  claude: integrationClaudeService,
  deepseek: integrationDeepSeekService,
  gemini: integrationGeminiService,
  muse: integrationMuseService,
  openai: integrationOpenAIService,
  openrouter: integrationOpenRouterService,
} satisfies Record<
  AiProviderPathParam,
  {
    findByWorkspaceId: (
      workspaceId: string,
    ) => Promise<AiProviderRow | undefined>
    disconnect: (workspaceId: string) => Promise<void>
  }
>

// The services' `update` signatures differ (OpenAI also needs the row `id`),
// so each provider gets a tiny adapter. `satisfies Record<AiProviderPathParam>`
// makes adding a provider to the path enum without an updater a compile error.
const aiProviderAutoReplyUpdaters = {
  claude: ({ workspaceId, autoReply }) =>
    integrationClaudeService.update({ workspaceId }, { autoReply }),
  deepseek: ({ workspaceId, autoReply }) =>
    integrationDeepSeekService.update({ workspaceId }, { autoReply }),
  gemini: ({ workspaceId, autoReply }) =>
    integrationGeminiService.update({ workspaceId }, { autoReply }),
  muse: ({ workspaceId, autoReply }) =>
    integrationMuseService.update({ workspaceId }, { autoReply }),
  openai: ({ workspaceId, id, autoReply }) =>
    integrationOpenAIService.update({ workspaceId, id }, { autoReply }),
  openrouter: ({ workspaceId, autoReply }) =>
    integrationOpenRouterService.update(workspaceId, { autoReply }),
} satisfies Record<
  AiProviderPathParam,
  (props: {
    workspaceId: string
    id: string
    autoReply: boolean
  }) => Promise<unknown>
>

export const integrationsAiPublicRouter = {
  getAiProvider: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/integrations/ai/{provider}",
      summary: "Get AI provider integration",
      description:
        "Returns one AI provider's connected model and settings, and whether it runs on the workspace's own key or the platform key (`credentialSource`), without ever exposing a key. Use `connections.create` to connect it and `integrations.updateAiProvider` to switch the key source.",
      tags: ["Integrations"],
    })
    .input(getAiProviderRequest)
    .output(publicAiProviderResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) =>
      findResourceOrFail(context.workspace.id, input.provider),
    ),

  listAiPlatformProviders: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/integrations/ai-platform-providers",
      summary: "List platform AI providers",
      description:
        "Lists the AI providers whose shared platform API key this workspace can use instead of its own (`credentialSource: platform`). Each entry says whether it is `available` now, the `reason` when not. Opting in needs `acceptedPlatformKey: true`. `models` lists the models the workspace may use on the platform key and the bot messages each provider call deducts; any other model is refused. Never returns a key and never calls a provider.",
      tags: ["Integrations"],
    })
    .output(listAiPlatformProvidersResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context }) => ({
      data: await aiPlatformCredentialService.listAvailability({
        workspaceId: context.workspace.id,
      }),
    })),

  connectAiProvider: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/integrations/ai/{provider}",
      summary: "Connect or update AI provider integration",
      description:
        "Deprecated — use `POST /v1/connections` instead. Upserts the AI provider integration for the workspace — connects it if not already configured, otherwise replaces the stored configuration (including the API key). Always stores your own API key; on a provider using the platform key this switches it back to your own key. Use `PATCH` with `credentialSource` to choose the platform key.",
      deprecated: true,
      tags: ["Integrations"],
    })
    .input(getAiProviderRequest.extend(connectAiProviderRequest.shape))
    .output(publicAiProviderResource)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      // `allowUpdate: true` — this route has always upserted (replacing an
      // already-connected provider's stored API key/config on repeat
      // calls), unlike the strict "reject if already connected" semantics
      // `connectFromCredentials` otherwise enforces for a fresh connect.
      await connectionService.connectFromCredentials({
        workspaceId: context.workspace.id,
        provider: input.provider,
        config: {
          apiKey: input.apiKey,
          model: input.model,
          temperature: input.temperature,
          maxOutputTokens: input.maxOutputTokens,
        },
        allowUpdate: true,
      })

      await aiIntegrationService.invalidateCache(
        context.workspace.id,
        aiProviders.enum[input.provider],
      )

      return await findResourceOrFail(context.workspace.id, input.provider)
    }),

  updateAiProvider: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/integrations/ai/{provider}",
      summary: "Update AI provider settings",
      description:
        "Updates one connected AI provider (claude, deepseek, gemini, muse, openai or openrouter). `autoReply` turns the AI Reply switch on or off — on, the provider starts answering real inbound messages. `credentialSource` switches where the API key comes from: `own` with `apiKey` (verified first), or `platform` with `acceptedPlatformKey: true` to use the platform's shared key (see `integrations.listAiPlatformProviders`); switching to `platform` deletes the stored own key. Omitted fields are left unchanged; the model and token settings are never changed here. Connect the provider first with `connections.create`; read the result with `integrations.getAiProvider`. OpenAI-compatible integrations are not supported by this operation.",
      tags: ["Integrations"],
    })
    .input(updateAiProviderRequest)
    .output(publicAiProviderResource)
    .errors(possibleErrorsOnUpdatingAiProvider)
    .handler(async ({ context, input }) => {
      const workspaceId = context.workspace.id
      const service = aiProviderServices[input.provider]
      const existing = await service.findByWorkspaceId(workspaceId)
      if (!existing) {
        throw notFoundException(`${input.provider} integration not found`)
      }

      // Same path as the Connect dialog: the provider's `fromCredentials`
      // (own key verified; platform → pointer only) plus the platform opt-in
      // gate and confirmation check inside `connectFromCredentials`.
      if (input.credentialSource) {
        await connectionService.connectFromCredentials({
          workspaceId,
          provider: input.provider,
          config:
            input.credentialSource === "platform"
              ? {
                  credentialSource: "platform",
                  acceptedPlatformKey: input.acceptedPlatformKey,
                }
              : { credentialSource: "own", apiKey: input.apiKey },
          allowUpdate: true,
        })
      }

      // PATCH merges a partial change: an omitted `autoReply` is left as is.
      if (input.autoReply !== undefined) {
        await aiProviderAutoReplyUpdaters[input.provider]({
          workspaceId,
          id: existing.id,
          autoReply: input.autoReply,
        })
      }

      if (input.credentialSource || input.autoReply !== undefined) {
        // Required: the worker reads AI integrations through a cache, so
        // without this the change only applies once the TTL expires.
        await aiIntegrationService.invalidateCache(
          workspaceId,
          aiProviders.enum[input.provider],
        )
      }

      return await findResourceOrFail(workspaceId, input.provider)
    }),

  disconnectAiProvider: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/integrations/ai/{provider}",
      summary: "Disconnect AI provider integration",
      description:
        "Deprecated — use `DELETE /v1/connections/{id}` instead. Kept for backward compatibility.",
      deprecated: true,
      tags: ["Integrations"],
      successStatus: 204,
    })
    .input(getAiProviderRequest)
    .errors(possibleErrorsOnMutatingResource)
    .handler(async ({ context, input }) => {
      const service = aiProviderServices[input.provider]
      const connection = await connectionStateService.findByProviderSourceId({
        workspaceId: context.workspace.id,
        provider: input.provider,
        sourceId: "workspace",
      })
      // Idempotent, same as the pre-Connection-domain per-provider
      // `disconnect(workspaceId)` this aliases: a no-op when already
      // disconnected, not a 404. A workspace not yet backfilled into
      // `Connection` falls back to that legacy per-provider disconnect
      // directly — otherwise a stored API key would survive a
      // "disconnect" that silently no-ops here.
      if (connection) {
        await connectionService.disconnect({
          connectionId: connection.id,
          workspaceId: context.workspace.id,
        })
      } else {
        await service.disconnect(context.workspace.id)
      }

      await aiIntegrationService.invalidateCache(
        context.workspace.id,
        aiProviders.enum[input.provider],
      )
    }),
}
