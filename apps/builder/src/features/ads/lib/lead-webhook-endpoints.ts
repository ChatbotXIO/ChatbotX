import {
  adsLeadWebhookEndpointService,
  type LeadWebhookEndpointView,
} from "@chatbotx.io/business/ads-lead/webhook-endpoint"
import { resolveTenantProviderOrigin } from "@/lib/provider-origin"

/** The path Google posts to; `publicId` is the unguessable part. */
export const GOOGLE_LEAD_ENDPOINT_PATH = "/integrations/ads-leads/google"

const toPublic = (view: LeadWebhookEndpointView, origin: string) => {
  const { publicId, previousKeyUntil, network: _network, ...rest } = view
  return {
    ...rest,
    network: "google" as const,
    previousKeyValidUntil: previousKeyUntil,
    url: new URL(`${GOOGLE_LEAD_ENDPOINT_PATH}/${publicId}`, origin).toString(),
  }
}

type Owner = { workspaceId: string; ownerId: string }

/**
 * The lead form addresses, shared by the public API and the builder: the same service calls, with
 * the address built on the origin the owner's Google Ads connection uses (their own domain, else
 * the platform's).
 */
export const leadWebhookEndpoints = {
  async list({ workspaceId, ownerId }: Owner) {
    const [origin, items] = await Promise.all([
      resolveTenantProviderOrigin(ownerId),
      adsLeadWebhookEndpointService.list(workspaceId),
    ])
    return { items: items.map((item) => toPublic(item, origin)) }
  },

  async create({ workspaceId, ownerId }: Owner) {
    const created = await adsLeadWebhookEndpointService.createForGoogle({
      workspaceId,
    })
    const origin = await resolveTenantProviderOrigin(ownerId)
    return { ...toPublic(created, origin), key: created.key }
  },

  async rotateKey({
    workspaceId,
    ownerId,
    endpointId,
  }: Owner & { endpointId: string }) {
    const rotated = await adsLeadWebhookEndpointService.rotateKey({
      workspaceId,
      id: endpointId,
    })
    const origin = await resolveTenantProviderOrigin(ownerId)
    return { ...toPublic(rotated, origin), key: rotated.key }
  },

  async delete({
    workspaceId,
    endpointId,
  }: {
    workspaceId: string
    endpointId: string
  }) {
    await adsLeadWebhookEndpointService.delete({ workspaceId, id: endpointId })
    return { endpointId, deleted: true as const }
  },
}
