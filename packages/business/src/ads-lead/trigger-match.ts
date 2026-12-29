import {
  type AdsAdOwnershipNetwork,
  type LeadReceivedConditionValue,
  leadReceivedConditionValueSchema,
} from "@chatbotx.io/database/partials"
import { adsAdOwnershipRepository } from "@chatbotx.io/database/repositories/ads-ad-ownership"

type LeadReceivedEvent = {
  network?: string
  adNetwork?: string | null
  formId?: string | null
  adId?: string | null
  adAccountId?: string | null
}

const OWNED_NETWORKS: readonly string[] = ["meta", "tiktok"]

const isOwnedNetwork = (network: string): network is AdsAdOwnershipNetwork =>
  OWNED_NETWORKS.includes(network)

/**
 * Whether a lead fits a `leadReceived` condition: every pin the condition holds must match, and a
 * pin the lead cannot answer (no form, an ad whose account is not known yet) never matches. A
 * `value` that cannot be read narrows to nothing rather than widening to "any lead". An empty
 * `value` is any lead.
 */
export const leadMatchesTriggerCondition = async (input: {
  workspaceId: string
  value: unknown
  event: LeadReceivedEvent
}): Promise<boolean> => {
  if (input.value === null || input.value === undefined) {
    return true
  }
  const parsed = leadReceivedConditionValueSchema.safeParse(input.value)
  if (!parsed.success) {
    return false
  }
  const pinned: LeadReceivedConditionValue = parsed.data
  const { event } = input
  if (pinned.network && pinned.network !== event.network) {
    return false
  }
  if (pinned.formId && pinned.formId !== event.formId) {
    return false
  }
  if (!pinned.adAccountId) {
    return true
  }
  // A network that names the lead's account itself (Google) is matched on it directly.
  if (event.adAccountId) {
    return event.adAccountId === pinned.adAccountId
  }
  const { adId, adNetwork } = event
  if (!(adId && adNetwork && isOwnedNetwork(adNetwork))) {
    return false
  }
  const owner = await adsAdOwnershipRepository.findAdAccountId({
    workspaceId: input.workspaceId,
    network: adNetwork,
    adKey: adId,
  })
  return owner === pinned.adAccountId
}
