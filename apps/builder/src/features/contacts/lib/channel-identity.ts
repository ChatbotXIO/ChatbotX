import { type ChannelType, channelTypes } from "@chatbotx.io/database/partials"
import { isSourceUserIdKeyedIdentity } from "@chatbotx.io/sdk"
import {
  CHANNEL_CONTACT_IDENTITIES,
  type ContactIdentityLabelKey,
} from "@chatbotx.io/utils/contact-identifier"
import type { ContactInboxResource } from "../../contact-inboxes/schema/resource"

type SourceIdentityConfig = {
  labelKey: ContactIdentityLabelKey | "fields.channelIdentity.channelId"
  hideWhenSourceUserIdKeyed: boolean
}

/** `omnichannel` never owns a ContactInbox, so it only gets the generic label. */
const GENERIC_SOURCE_IDENTITY: SourceIdentityConfig = {
  labelKey: "fields.channelIdentity.channelId",
  hideWhenSourceUserIdKeyed: false,
}

/**
 * Label for `ContactInbox.sourceId`, in each platform's own term for the id
 * it keys the contact by, from the channel identity registry. WhatsApp's
 * sourceId is the phone-based `wa_id`; its BSUID lives in `sourceUserId`.
 */
export const sourceIdentityConfigByChannel: Record<
  ChannelType,
  SourceIdentityConfig
> = Object.fromEntries(
  channelTypes.options.map((channel) => {
    const identity = CHANNEL_CONTACT_IDENTITIES[channel].sourceId
    const config: SourceIdentityConfig = identity
      ? {
          labelKey: identity.labelKey,
          hideWhenSourceUserIdKeyed:
            identity.excludesSourceUserIdKeyedRows === true,
        }
      : GENERIC_SOURCE_IDENTITY
    return [channel, config]
  }),
) as Record<ChannelType, SourceIdentityConfig>

export type SourceIdLabelKey = SourceIdentityConfig["labelKey"]

/**
 * The channel-side id row for the contact panel, or null when there is
 * nothing to show. A WhatsApp user who hides their phone is keyed by BSUID, so
 * their sourceId IS the BSUID — the BSUID row already shows it, and labelling
 * it "WhatsApp ID" would be wrong.
 */
export const resolveSourceIdentity = (
  contactInbox:
    | Pick<ContactInboxResource, "channel" | "sourceId" | "sourceUserId">
    | undefined,
): { labelKey: SourceIdLabelKey; value: string } | null => {
  const sourceId = contactInbox?.sourceId
  if (!sourceId) {
    return null
  }
  const parsedChannel = channelTypes.safeParse(contactInbox.channel)
  const channel = parsedChannel.success
    ? parsedChannel.data
    : channelTypes.enum.omnichannel
  const config = sourceIdentityConfigByChannel[channel]
  if (
    config.hideWhenSourceUserIdKeyed &&
    isSourceUserIdKeyedIdentity({ ...contactInbox, sourceId })
  ) {
    return null
  }
  return { labelKey: config.labelKey, value: sourceId }
}

/**
 * The meaning of the identity labels that are a bare acronym. The label stays
 * short so it fits the panel's narrow label column; the meaning is shown on
 * hover.
 */
const IDENTITY_HINT_KEYS = new Map<string, string>([
  ["fields.channelIdentity.psid", "fields.channelIdentity.hint.psid"],
  ["fields.channelIdentity.igsid", "fields.channelIdentity.hint.igsid"],
  ["fields.channelIdentity.bsuid", "fields.channelIdentity.hint.bsuid"],
] satisfies [ContactIdentityLabelKey, string][])

/** The translated meaning of an identity label (BSUID → "Business-Scoped User ID"), if it has one. */
export const identityHint = (
  labelKey: string,
  t: (key: string) => string,
): string | undefined => {
  const hintKey = IDENTITY_HINT_KEYS.get(labelKey)
  return hintKey ? t(hintKey) : undefined
}
