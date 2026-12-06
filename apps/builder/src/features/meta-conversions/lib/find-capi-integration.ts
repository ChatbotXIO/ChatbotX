import {
  instagramIntegrationService,
  integrationWhatsappService,
  type MetaConversionsChannel,
  type MetaConversionsIntegrationByChannel,
  messengerIntegrationService,
} from "@chatbotx.io/business"
import { isFacebookLoginIntegration } from "@chatbotx.io/business/meta-conversions/instagram-login"

type WorkspaceIntegrationRef = { id: string; workspaceId: string }

type IntegrationLookup<TChannel extends MetaConversionsChannel> = (
  ref: WorkspaceIntegrationRef,
) => Promise<MetaConversionsIntegrationByChannel[TChannel] | null>

const lookupByChannel: {
  [TChannel in MetaConversionsChannel]: IntegrationLookup<TChannel>
} = {
  // Messenger/Instagram lookups resolve `undefined` for a miss; normalise to
  // `null` so every channel shares one return shape.
  messenger: async (ref) =>
    (await messengerIntegrationService.findByIdForWorkspace(ref)) ?? null,
  instagram: async (ref) =>
    (await instagramIntegrationService.findByIdForWorkspace(ref)) ?? null,
  whatsapp: (ref) => integrationWhatsappService.findByIdForWorkspace(ref),
}

/**
 * Loads the CAPI-capable integration row for a channel, workspace-scoped.
 * Lets one server action serve all three channels instead of three copies;
 * the cast only re-states what the mapped-type map above already guarantees
 * per key (TypeScript cannot narrow an indexed access on a generic key).
 */
export const findCapiIntegration = <TChannel extends MetaConversionsChannel>(
  channel: TChannel,
  ref: WorkspaceIntegrationRef,
): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> =>
  (lookupByChannel[channel] as IntegrationLookup<TChannel>)(ref)

type IntegrationFilter<TChannel extends MetaConversionsChannel> = (
  integration: MetaConversionsIntegrationByChannel[TChannel],
) => boolean

/**
 * The channels where only some integrations have a Conversions API: Instagram
 * Business Login accounts have none, only those that log in with Facebook do.
 */
const hasCapiByChannel: {
  [TChannel in MetaConversionsChannel]?: IntegrationFilter<TChannel>
} = {
  instagram: isFacebookLoginIntegration,
}

/** Whether a loaded integration can have a Conversions API: the one place the Instagram rule lives. */
export const hasCapi = <TChannel extends MetaConversionsChannel>(
  channel: TChannel,
  integration: MetaConversionsIntegrationByChannel[TChannel],
): boolean =>
  (hasCapiByChannel[channel] as IntegrationFilter<TChannel> | undefined)?.(
    integration,
  ) ?? true

/** `findCapiIntegration`, but an integration that cannot have a Conversions API is "not found" too. */
export const findCapiCapableIntegration = async <
  TChannel extends MetaConversionsChannel,
>(
  channel: TChannel,
  ref: WorkspaceIntegrationRef,
): Promise<MetaConversionsIntegrationByChannel[TChannel] | null> => {
  const integration = await findCapiIntegration(channel, ref)
  return integration && hasCapi(channel, integration) ? integration : null
}

export const integrationNotFoundErrorKey = {
  messenger: "messengerNotFound",
  instagram: "instagramNotFound",
  whatsapp: "whatsappNotFound",
} as const satisfies Record<MetaConversionsChannel, string>
