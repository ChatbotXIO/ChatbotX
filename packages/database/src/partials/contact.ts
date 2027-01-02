import { contactIdentifierFilterFields } from "@chatbotx.io/utils/contact-identifier"
import { operatorTypes } from "@chatbotx.io/utils/custom-field"
import z from "zod"
import { inboxAiStates } from "./conversation"

export const contactSources = z.enum([
  "inboundMessage",
  "webchat",
  "ads",
  "botLink",
  "chatPlugin",
  "comments",
  "liveComments",
  "imported",
  "api",
  "direct",
  "inboundWebhook",
])
export type ContactSource = z.infer<typeof contactSources>

/** The longest full name a member, the API or a channel sync may store. */
export const FULL_NAME_MAX_LENGTH = 200

export const profileSnapshotStates = z.enum([
  "pending",
  "captured",
  "unavailable",
  "failed",
])
export type ProfileSnapshotState = z.infer<typeof profileSnapshotStates>

/**
 * Channels whose integration implements `getProfileSnapshot`. The single
 * source for every "can this channel capture a profile snapshot" gate (claim,
 * recovery scans, import producers); adding a channel = add it here and
 * implement the handler.
 */
export const profileSnapshotChannels = [
  "instagram",
  "zalo",
  "zaloPersonal",
] as const
export type ProfileSnapshotChannel = (typeof profileSnapshotChannels)[number]

export const supportsProfileSnapshot = (
  channel: string,
): channel is ProfileSnapshotChannel =>
  profileSnapshotChannels.some((candidate) => candidate === channel)

/**
 * Per snapshot channel:
 * - `liveRead`: the channel may be called on every contact read (contact panel,
 *   public `contacts.get`, system fields, a flow Condition). Without it the
 *   channel is only called by an explicit refresh (and once when its contact is
 *   created); reads return the stored values.
 * - `factsWithProfile`: the profile lookup answers the facts in the same
 *   response (no extra request), so an explicit refresh asks for them in that
 *   one call instead of fetching them separately.
 */
const profileSnapshotCapabilities: Record<
  ProfileSnapshotChannel,
  { liveRead: boolean; factsWithProfile: boolean }
> = {
  instagram: { liveRead: true, factsWithProfile: false },
  zalo: { liveRead: false, factsWithProfile: true },
  zaloPersonal: { liveRead: false, factsWithProfile: true },
}

export const supportsLiveProfileSnapshot = (channel: string): boolean =>
  supportsProfileSnapshot(channel) &&
  profileSnapshotCapabilities[channel].liveRead

export const hasFactsWithProfileLookup = (channel: string): boolean =>
  supportsProfileSnapshot(channel) &&
  profileSnapshotCapabilities[channel].factsWithProfile

/**
 * Channels whose integration implements `getPostDetails` and whose comments are
 * tracked per post (`ChannelPost` / `ContactInboxPost`, the `commentedOnPost`
 * filter). The single source for every "can this channel track posts" gate;
 * adding a channel = add it here and implement the handler.
 */
export const postTrackingChannels = [
  "messenger",
  "instagram",
  "threads",
  "tiktok",
] as const
export type PostTrackingChannel = (typeof postTrackingChannels)[number]

export const supportsPostTracking = (
  channel: string,
): channel is PostTrackingChannel =>
  postTrackingChannels.some((candidate) => candidate === channel)

export const genderTypes = z.enum(["male", "female", "unknown"])
export type GenderType = z.infer<typeof genderTypes>

/**
 * Bounds the ad ids listed per contact (`{{ad_ids}}`, the contact export): a
 * contact can click far more ads than a message or a CSV cell needs.
 */
export const CONTACT_AD_IDS_LIMIT = 50

export const systemFieldTypes = z.enum([
  "first_name",
  "last_name",
  "full_name",
  "email",
  "phone",
  "user_country",
  "user_state",
  "user_city",
  "inbox_link",
  "gender",
  "locale",
  "language",
  "locale2",
  "ig_user_name",
  "ig_followers",
  "ig_verified",
  "ig_follow_business",
  "ig_business_follow_user",
  "profile_pic",
  "timezone",
  "timezone_name",
  "user_id",
  "subscribed_date",
  "fb_chat_link",
  "me",
  "user_code",
  "last_btn_title",
  "last_btt_title",
  "empty",
  "last_interaction",
  "last_order",
  "last_opportunity_id",
  "last_seen",
  "last_input",
  "last_input_type",
  "last_user_input_type",
  "last_text_input",
  "consecutive_failed_reply",
  "last_ref",
  "user_channel",
  "user_hash",
  "minigame_play_token",
  "mini_app_token",
  "shop_token",
  "leaderboard_view_token",
  "referral_name",
  "user_tags",
  "user_external_id",
  "user_source",
  "assigned_admin_name",
  "assigned_admin_email",
  "assigned_admin_id",
  "current_user_time",
  "chat_history",
  "chat_history_large",
  "chat_history_details",
  "chat_history_details_large",
  "ai.queued.messages",
  "user_notes",
  "last_user_note",
  "webchat",
  "webchat_parent_url",
  "avatar",

  "account_id",
  "account_name",
  "account_image",
  "api_key",
  "page_api_key",

  "last_ad",
  "last_ctwa",
  "ad_ids",
  "ad_id",
  "last_ad_source_url",
  "last_ad_source_platform",
  "last_ad_headline",
  "last_ad_body",
  "last_fb_comment",
  "last_post_id",
  "last_comment_id",
  "last_story_id",
  "total_new_tagged",
  "total_tagged",
  "last_latitude",
  "last_longitude",
  "last_error_log",
  "last_outbound_message_at",
  "last_commented_post_text",
  "last_call_recorded",
  "last_call_transcript",
  // Latest AI insights (Conversation Intelligence) analysis of the conversation.
  "conversation_summary",
  "conversation_next_action",
  "conversation_outcome",
  "conversation_intents",

  "last_step",
  "current_step",
  "booking_id",
  "booking_calendar",
  "booking_date",
  "booking_link",
  "member_name",
  "team_name",
  "admin_name",
  "admin_team_name",
  "last_input_failure",
  "last_points",
  "last_lead_id",
  "last_form_id",
  "last_form_name",
  "last_adgroup_id",
  "last_ad_name",
  "last_adset_id",
  "last_adset_name",
  "last_campaign_id",
  "last_campaign_name",

  "workspace_id",
  "workspace_name",
  "current_time",
  "page_user_name",
  "wa_user_id",
  "wa_user_name",
])
export type SystemFieldType = z.infer<typeof systemFieldTypes>

/**
 * System fields that cost a database lookup of their own to resolve. Code that
 * resolves every system field up front (the Execute JavaScript step's `input`)
 * skips them so a step does not pay one query per field on every run; they
 * stay reachable through a `{{key}}` placeholder, which resolves on demand.
 */
export const onDemandSystemFieldTypes: readonly SystemFieldType[] = [
  systemFieldTypes.enum.booking_id,
  systemFieldTypes.enum.last_points,
  systemFieldTypes.enum.last_lead_id,
  systemFieldTypes.enum.last_form_id,
  systemFieldTypes.enum.last_form_name,
  systemFieldTypes.enum.last_adgroup_id,
  systemFieldTypes.enum.last_ad_name,
  systemFieldTypes.enum.last_adset_id,
  systemFieldTypes.enum.last_adset_name,
  systemFieldTypes.enum.last_campaign_id,
  systemFieldTypes.enum.last_campaign_name,
  systemFieldTypes.enum.ad_ids,
  systemFieldTypes.enum.ad_id,
  systemFieldTypes.enum.admin_name,
  systemFieldTypes.enum.admin_team_name,
  systemFieldTypes.enum.last_text_input,
  systemFieldTypes.enum.page_api_key,
]

export const reservedCustomFieldNames = z.enum([])
export type ReservedCustomFieldName = z.infer<typeof reservedCustomFieldNames>

export const fillableContactKeys = [
  "phoneNumber",
  "email",
  "firstName",
  "lastName",
  "gender",
  "timezone",
] as const
export type FillableContactKey = (typeof fillableContactKeys)[number]

/**
 * The atomic contact-info kinds a contact can hold: exactly one is touched per
 * change, so this is what the `contactInfoUpdated` trigger reports (which info
 * type was updated).
 */
export const contactInfoTypes = z.enum(["phone", "email"])
export type ContactInfoType = z.infer<typeof contactInfoTypes>

/**
 * Selectable values for the `hasContactInfo` filter. Extends the atomic
 * {@link contactInfoTypes} with the `phoneAndEmail` composite so a contact can
 * be required to have BOTH a phone and an email, not just either one.
 */
export const contactInfoFilterValues = z.enum([
  "phone",
  "email",
  "phoneAndEmail",
])
export type ContactInfoFilterValue = z.infer<typeof contactInfoFilterValues>

/**
 * Values of the `botState` contact filter: the inbox AI states without
 * `paused`, which `conversationTransferredToHuman` already asks.
 */
export const contactBotStateFilterValues = inboxAiStates.exclude(["paused"])
export type ContactBotStateFilterValue = z.infer<
  typeof contactBotStateFilterValues
>

/**
 * Kinds of pause the `conversationTransferredToHuman` filter takes with
 * `in` / `notIn`: `scheduled` = paused until a set time, `forever` = paused
 * until someone turns the bot back on.
 */
export const contactBotPauseKindFilterValues = z.enum(["scheduled", "forever"])
export type ContactBotPauseKindFilterValue = z.infer<
  typeof contactBotPauseKindFilterValues
>

/**
 * Operators of the `botResumesAt` filter: a date compared with the time the
 * bot resumes, never empty or negated (a pause without an end never matches).
 */
export const contactBotResumesAtOperators = [
  operatorTypes.enum.eq,
  operatorTypes.enum.lt,
  operatorTypes.enum.lte,
  operatorTypes.enum.gt,
  operatorTypes.enum.gte,
  operatorTypes.enum.isBetween,
] as const

export const contactFilterFields = z.enum([
  "contactId",
  ...contactIdentifierFilterFields.options,
  "fullName",
  "country",
  "continent",
  "gender",
  "subscribedToBroadcast",
  "contactCreatedAt",
  "contactCreatedDateMinutesAgo",
  "source",
  "conversationTransferredToHuman",
  "botState",
  "botResumesAt",
  "interactedInLast24h",
  "followUp",
  "archived",
  "blocked",
  "existingContact",
  "isGuestUser",
  "currentChannel",
  "inbox",
  "subjectToEuRules",
  "timezone",
  "hasOpportunity",
  "hasOpenOpportunity",
  "hasWonOpportunity",
  "hasLostOpportunity",
  "instagramStoryReply",
  "followsBusinessOnInstagram",
  "businessFollowsUserOnInstagram",
  "verifiedAccountOnInstagram",
  "followerCountOnInstagram",
  "lastSent",
  "lastDelivered",
  "lastSeen",
  "lastSeenMinutesAgo",
  "lastInteraction",
  "lastInteractionMinutesAgo",
  "firstMessageAt",
  "unreplied",
  "unread",
  "appliedJobs",
  "email",
  "phone",
  "hasContactInfo",
  "tags",
  "completedWhatsAppFlows",
  "messengerList",
  "subscribedToDripCampaign",
  "conversationAssigned",
  "entryPointsLinks",
  "sentMessage",
  "keywordsReceived",
  "customFields",
  "customField",
  "botField",
  "executedFlow",
  "executedStep",
  "consecutiveAiFailures",
  "questionnaireStarted",
  "questionnaireInProgress",
  "questionnaireFinished",
  "couponTopic",
  "leaderboardScore",
  "pipelineItem",
  "votedOnPoll",
  "lastComment",
  "commentedOnPost",
  "reactedOnPost",
  "orderMarked",
  "commentedDuringLive",
  "reviewRecommendation",
  "lastTotalTaggedUsers",
  "lastTotalNewTaggedUsers",
  "phoneWasVerified",
  "optedInForSms",
  "broadcastSent",
  "broadcastDelivered",
  "broadcastSeen",
  "broadcastClicked",
  "broadcastFailed",
  "emailWasVerified",
  "optedInForEmail",
  "emailSent",
  "emailDelivered",
  "emailOpened",
  "emailClicked",
  "isWithinWorkingHours",
  "currentDate",
  "currentTime",
  "currentDayOfMonth",
  "currentDayOfWeek",
  "currentMonth",
  "bought",
  "boughtItems",
  "totalSpent",
  "numberOfOrders",
  "orderStatus",
  "shoppingCartTotal",
  "shoppingCartSubtotal",
  "shoppingCartIsEmpty",
  "shoppingCartContainsItems",
  "lastSentMessageFailed",
  "lastUserInput",
  "lastUserInputType",
  "locale",
  "language",
  "fromCtwaAd",
  "fromGoogleAd",
  "fromTiktokAd",
  "clickedAd",
  "clickedAdProvider",
  "visitedWebPage",
  "visitedWebParam",
  "privateReplyReceived",
  "originatedFromAd",
  "originatedFromAdProvider",
  "originatedFromWebPage",
  "originatedFromWebParam",
  "channelOrderCreated",
  "ctwaConversion",
  "ctwaRetarget",
])
export type ContactFilterField = z.infer<typeof contactFilterFields>

/**
 * The filters that read the profile snapshot columns, with the one channel each
 * is about (the filter ignores every other channel's contact inboxes). A flow
 * Condition re-fetches the snapshot only for the channel its filter is about.
 */
export const profileSnapshotFilterChannels = {
  followsBusinessOnInstagram: "instagram",
  businessFollowsUserOnInstagram: "instagram",
  verifiedAccountOnInstagram: "instagram",
  followerCountOnInstagram: "instagram",
} as const satisfies Partial<Record<ContactFilterField, ProfileSnapshotChannel>>

/** The channel a filter on the profile snapshot is about; undefined for any other field. */
export const profileSnapshotFilterChannelOf = (
  field: string,
): ProfileSnapshotChannel | undefined =>
  Object.hasOwn(profileSnapshotFilterChannels, field)
    ? profileSnapshotFilterChannels[
        field as keyof typeof profileSnapshotFilterChannels
      ]
    : undefined
