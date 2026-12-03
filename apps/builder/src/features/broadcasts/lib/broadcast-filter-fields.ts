import {
  type BroadcastSubaction,
  broadcastSubactions,
  type ChannelType,
  type ContactFilterField,
  channelTypes,
  contactFilterFields,
  requiresRecentInteractionWindow,
} from "@chatbotx.io/database/partials"
import { EMAIL_PHONE_FILTER_FIELDS } from "@chatbotx.io/database/queries/contact-filter/permission"

const CHANNEL_SCOPED_EXCLUDED_FIELDS = [
  contactFilterFields.enum.currentChannel,
] satisfies ContactFilterField[]

const TEMPLATE_MESSAGE_EXCLUDED_FIELDS = [
  ...CHANNEL_SCOPED_EXCLUDED_FIELDS,
  contactFilterFields.enum.inbox,
] satisfies ContactFilterField[]

const RECENT_INTERACTION_WINDOW_EXCLUDED_FIELDS = [
  ...CHANNEL_SCOPED_EXCLUDED_FIELDS,
  contactFilterFields.enum.interactedInLast24h,
] satisfies ContactFilterField[]

const TEMPLATE_MESSAGE_SUBACTIONS = new Set<BroadcastSubaction>([
  broadcastSubactions.enum.whatsappTemplateMessage,
  broadcastSubactions.enum.messengerTemplateMessage,
])

const isTemplateMessageSubaction = (
  subaction: BroadcastSubaction | null | undefined,
): boolean => (subaction ? TEMPLATE_MESSAGE_SUBACTIONS.has(subaction) : false)

const NO_RESTRICTED_FIELDS: ContactFilterField[] = []
const RESTRICTED_FIELDS: ContactFilterField[] = [...EMAIL_PHONE_FILTER_FIELDS]

/**
 * The filter fields a member without email/phone permission may not use. They
 * are hidden from the condition picker, and a stored condition on one is shown
 * locked (the broadcast service refuses to save or send it).
 */
export const getBroadcastRestrictedFilterFields = (
  canViewEmailAndPhone = true,
): ContactFilterField[] =>
  canViewEmailAndPhone ? NO_RESTRICTED_FIELDS : RESTRICTED_FIELDS

export const getBroadcastExcludedFilterFields = ({
  channel,
  canViewEmailAndPhone = true,
  subaction,
}: {
  channel?: ChannelType | null
  canViewEmailAndPhone?: boolean
  subaction?: BroadcastSubaction | null
} = {}): ContactFilterField[] => {
  const permissionExcludedFields =
    getBroadcastRestrictedFilterFields(canViewEmailAndPhone)

  if (!channel || channel === channelTypes.enum.omnichannel) {
    return permissionExcludedFields
  }

  if (isTemplateMessageSubaction(subaction)) {
    return [...TEMPLATE_MESSAGE_EXCLUDED_FIELDS, ...permissionExcludedFields]
  }

  if (requiresRecentInteractionWindow(subaction)) {
    return [
      ...RECENT_INTERACTION_WINDOW_EXCLUDED_FIELDS,
      ...permissionExcludedFields,
    ]
  }

  return [...CHANNEL_SCOPED_EXCLUDED_FIELDS, ...permissionExcludedFields]
}
