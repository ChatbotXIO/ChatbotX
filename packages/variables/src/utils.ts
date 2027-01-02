import {
  appointmentService,
  buildAppointmentUrl,
  contactReferralEventService,
  conversationService,
  facebookLeadAdsLeadService,
  intelligenceOutcomeLabel,
  messageService,
  questionnaireSubmissionService,
  resolveContactAvatarUrl,
  resolveTenantSettings,
  workspaceApiTokenService,
} from "@chatbotx.io/business"
import {
  languageFromLocale,
  normalizeStoredTimezone,
  offsetFromStoredTimezone,
} from "@chatbotx.io/business/contact-locale"
import { loadLastPipelineItemId } from "@chatbotx.io/business/pipeline/variable-targets"
import { resolveGenderLabel } from "@chatbotx.io/business/system-field"
import { isWorkspaceScheduledForDeletion } from "@chatbotx.io/business/workspace-lifecycle/predicates"
import { ensureContactAvatarMirrored } from "@chatbotx.io/channel-registry/media-hydration"
import {
  type ContactSource,
  contactSources,
  type SystemFieldType,
  systemFieldTypes,
} from "@chatbotx.io/database/partials"
import type { MessageModel } from "@chatbotx.io/database/types"
import { signAppointmentScheduleToken } from "@chatbotx.io/encryption"
import { signLeaderboardViewToken } from "@chatbotx.io/encryption/leaderboard-view-token"
import { signMiniAppToken } from "@chatbotx.io/encryption/mini-app-token"
import { signMinigamePlayToken } from "@chatbotx.io/encryption/minigame-play-token"
import { signShopToken } from "@chatbotx.io/encryption/shop-token"
import { signUserHash } from "@chatbotx.io/encryption/user-hash"
import { isEmailThreadSourceId } from "@chatbotx.io/utils"
import {
  DATE_FORMAT,
  DATE_TIME_FORMAT,
  DEFAULT_FILTER_TIMEZONE,
  formatCustomFieldValueInTimeZone,
  formatWithFallback,
} from "@chatbotx.io/utils/datetime"
import { VARIABLE_PLACEHOLDER_SOURCE } from "@chatbotx.io/utils/variables"
import {
  getAssignedTeamName,
  listSenderTeamNames,
  resolveAssigneeEmail,
  resolveAssigneeId,
  resolveAssigneeName,
  resolveSenderName,
} from "./helpers/assigned"
import {
  findPrimaryContactChannel,
  getFirstContactAdId,
  getLatestContactNoteString,
  listContactAdIdsString,
  listContactNotesString,
  listContactTagsString,
} from "./helpers/contact"
import { getConversationInsights } from "./helpers/conversation-intelligence"
import {
  getIntegrationField,
  getLastCommentedPostText,
} from "./helpers/integration-fields"
import {
  getContactLastCallRecording,
  getContactLastCallTranscript,
} from "./helpers/last-call"
import {
  getContactLastInput,
  getContactLastInputType,
  getContactLastTextInput,
} from "./helpers/last-input"
import { getLeaderboardReferrerName } from "./helpers/leaderboard"
import { getChatHistory } from "./helpers/message"
import { getQueuedMessages } from "./helpers/queued-messages"
import { toPublicStorageUrl } from "./helpers/storage-url"
import { logger } from "./logger"
import type { ContactVariableContext, ReplaceVariableProps } from "./schema"

const LOCALE_SEPARATOR_RE = /[-_]/
// Exported so javascript-interpolation.ts scans the same placeholder syntax as
// the message-text path. Built (global, for `matchAll`/`replace`) from the
// shared canonical grammar in `@chatbotx.io/utils` — the single source of truth,
// so both resolvers and the flow-builder validators can't drift.
export const VARIABLE_PLACEHOLDER_REGEX = new RegExp(
  VARIABLE_PLACEHOLDER_SOURCE,
  "g",
)
// `{{gender}}` renders a salutation ("Anh" / "anh"), so its case depends on
// where the placeholder sits — a call the position-independent mapping can't
// make. resolveGenderLabel returns the opening form; inside a sentence it is
// that label lowercased.
const SENTENCE_CASED_VARIABLES = new Set<string>([systemFieldTypes.enum.gender])

// The text before a placeholder that opens the message, a line, or a sentence.
const SENTENCE_OPENING_RE = /(?:^|[.!?…\n\r])[\s"'“‘([]*$/

const contactSourceLabels: Record<ContactSource, string> = {
  [contactSources.enum.inboundMessage]: "Inbound Message",
  [contactSources.enum.webchat]: "Webchat",
  [contactSources.enum.ads]: "Ads",
  [contactSources.enum.botLink]: "Bot Link",
  [contactSources.enum.chatPlugin]: "Chat Plugin",
  [contactSources.enum.comments]: "Facebook/IG Comment",
  [contactSources.enum.liveComments]: "Facebook/IG Livestream",
  [contactSources.enum.imported]: "Imported",
  [contactSources.enum.api]: "API",
  [contactSources.enum.direct]: "Direct",
  [contactSources.enum.inboundWebhook]: "Inbound Webhook",
}

// Comments also arrive from channels outside Meta; those get their own name
// instead of the "Facebook/IG" label. Only Facebook and Instagram have lives.
const commentSourceLabelsByChannel: Partial<Record<string, string>> = {
  tiktok: "TikTok Comment",
  threads: "Threads Comment",
}

const formatContactSource = (
  source: string | null | undefined,
  channel: string | null | undefined,
): string => {
  if (!source) {
    return "Unknown"
  }
  const parsedSource = contactSources.safeParse(source)
  if (!parsedSource.success) {
    return source
  }
  const channelCommentLabel = channel
    ? commentSourceLabelsByChannel[channel]
    : undefined
  if (
    parsedSource.data === contactSources.enum.comments &&
    channelCommentLabel
  ) {
    return channelCommentLabel
  }
  return contactSourceLabels[parsedSource.data]
}

const capitalizeFirstLetter = (value: string | null): string | null => {
  if (!value) {
    return value
  }
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export type InterpolateOptions = {
  /** Case `{{gender}}` by position. Prose wants it; URLs and JSON must not. */
  sentenceCase?: boolean
}

export const extractVariables = (text: string): string[] => [
  ...new Set(
    Array.from(text.matchAll(VARIABLE_PLACEHOLDER_REGEX), (match) =>
      match[1].trim(),
    ),
  ),
]

export const interpolate = (
  text: string,
  mapping: Record<string, string>,
  options: InterpolateOptions = {},
): string =>
  text.replace(
    VARIABLE_PLACEHOLDER_REGEX,
    (match, variable: string, offset: number) => {
      const key = variable.trim()
      const value = mapping[key]
      if (value === undefined) {
        return match
      }
      if (!(options.sentenceCase && SENTENCE_CASED_VARIABLES.has(key))) {
        return value
      }
      return SENTENCE_OPENING_RE.test(text.slice(0, offset))
        ? value
        : value.toLowerCase()
    },
  )

// Canonical definition — contact-variable.ts and javascript-interpolation.ts
// both import this instead of redefining it, so the `raw:` prefix can't
// drift between the message-text resolver and the JS-code resolver.
export const RAW_CUSTOM_FIELD_VARIABLE_PREFIX = "raw:"

// Canonical definition — contact-variable.ts and javascript-interpolation.ts
// both import this instead of redefining it, so the `raw:` prefix and
// name-stripping logic can't drift between the message-text resolver and the
// JS-code resolver. Matches custom-field names exactly (no trimming): the
// map is keyed by the raw `customField.name`, and the token is built from
// that same name, so any normalisation here would break names with
// meaningful surrounding whitespace.
export const toRawCustomFieldName = (variable: string): string =>
  variable.slice(RAW_CUSTOM_FIELD_VARIABLE_PREFIX.length)

const getTimezone = ({
  contact,
  workspace,
}: ContactVariableContext): string | null =>
  workspace?.timezone ?? normalizeStoredTimezone(contact.timezone)

export const getContactTimezone = ({
  contact,
  workspace,
}: ContactVariableContext): string | null =>
  normalizeStoredTimezone(contact.timezone) ??
  workspace?.timezone ??
  DEFAULT_FILTER_TIMEZONE

export const formatDate = (
  date: Date | string | null | undefined,
  timezone: string | null,
): string | null => {
  if (!date) {
    return null
  }

  return formatWithFallback(date, timezone, DATE_FORMAT)
}

export const formatDateTime = (
  date: Date | string | null | undefined,
  timezone: string | null,
): string | null => {
  if (!date) {
    return null
  }

  return formatWithFallback(date, timezone, DATE_TIME_FORMAT)
}

export const renderCustomFieldValue = (
  type: string,
  value: string | null | undefined,
  timezone: string | null | undefined,
): string =>
  formatCustomFieldValueInTimeZone(
    type,
    value,
    timezone ?? DEFAULT_FILTER_TIMEZONE,
  )

const getWorkspaceLogo = ({
  workspace,
}: ContactVariableContext): string | null => {
  if (!workspace?.logo) {
    return null
  }

  return workspace.logo
}

const resolveVariableContactAvatarUrl = async (
  context: ContactVariableContext,
): Promise<string | null> => {
  const { contact, contactInbox } = context
  return await resolveContactAvatarUrl(
    {
      workspaceId: contact.workspaceId,
      contact,
      contactInbox,
    },
    (key) => toPublicStorageUrl(key, contact.workspaceId),
    ensureContactAvatarMirrored,
  )
}

const getContactLocationValue = (
  contact: ContactVariableContext["contact"],
  key: "latitude" | "longitude",
): string | null => {
  const value = contact.location?.[key]
  return typeof value === "number" ? String(value) : null
}

const getReferralValue = (
  contactInbox: ContactVariableContext["contactInbox"],
  key:
    | "adId"
    | "adTitle"
    | "adBody"
    | "ctwaClid"
    | "sourceUrl"
    | "sourcePlatform",
): string | null => {
  const value = contactInbox?.referral?.[key]
  return typeof value === "string" && value.length > 0 ? value : null
}

const getFlowStepValue = async (
  context: ContactVariableContext,
  key: "lastStep" | "currentStep",
): Promise<string | null> => {
  const conversation = isEmailThreadSourceId(context.conversation?.sourceId)
    ? context.conversation
    : await conversationService.findDMByContact({
        workspaceId: context.contact.workspaceId,
        contactId: context.contact.id,
      })
  return conversation?.[key] ?? null
}

// The user's own last comment is stored as a pointer to the exact Message row.
// `createdAt` is part of the lookup because Message is time-partitioned.
const getLastUserComment = async (
  context: ContactVariableContext,
): Promise<MessageModel | null> => {
  const { contact, contactInbox } = context
  if (
    !(contactInbox?.lastCommentMessageId && contactInbox.lastCommentMessageAt)
  ) {
    return null
  }

  const message = await messageService.findById({
    id: contactInbox.lastCommentMessageId,
    createdAt: contactInbox.lastCommentMessageAt,
    workspaceId: contact.workspaceId,
  })
  if (!message || message.deletedAt) {
    return null
  }

  return message
}

const getCommentMessagePostId = (
  message: MessageModel | null,
): string | null => {
  const postId = message?.contentAttributes?.postId
  return typeof postId === "string" ? postId : null
}

/**
 * Lifetime tag counters, accumulated on the contact by comment automations
 * with `trackUserTags` on (see `contactService.incrementTagCounters`). The
 * `typeof` guard is for a contact serialized into a job payload before the
 * columns existed — an unknown total renders empty, not "undefined".
 */
const getContactTagCount = (
  contact: ContactVariableContext["contact"],
  key: "totalTagged" | "totalNewTagged",
): string | null => {
  const count: unknown = contact[key]
  return typeof count === "number" ? String(count) : null
}

const getAppointment = async (
  context: ContactVariableContext,
): Promise<Awaited<ReturnType<typeof appointmentService.findBy>> | null> => {
  if (context.appointmentId) {
    const appointment = await appointmentService.findBy({
      workspaceId: context.contact.workspaceId,
      id: context.appointmentId,
    })

    return appointment && appointment.contactId === context.contact.id
      ? appointment
      : null
  }

  const latest = await appointmentService.findLatestForContact({
    workspaceId: context.contact.workspaceId,
    contactId: context.contact.id,
  })

  return latest ?? null
}

const getLastQuestionnairePoints = async (
  context: ContactVariableContext,
): Promise<string | null> => {
  const submission =
    await questionnaireSubmissionService.findLatestCompletedForContact({
      workspaceId: context.contact.workspaceId,
      contactId: context.contact.id,
    })

  // A contact who never completed a scored questionnaire has 0 points (the
  // value imported flows expect), not an empty substitution.
  return String(submission?.totalPoints ?? 0)
}

const getFlowSenderValue = async (
  context: ContactVariableContext,
  resolve: (props: {
    workspaceId: string
    userId: string
  }) => Promise<string | null>,
): Promise<string | null> =>
  context.sentByUserId
    ? await resolve({
        workspaceId: context.contact.workspaceId,
        userId: context.sentByUserId,
      })
    : null

const getLatestLeadValue = async (
  context: ContactVariableContext,
  key:
    | "leadgenId"
    | "formId"
    | "formName"
    | "adgroupId"
    | "adId"
    | "adName"
    | "adsetId"
    | "adsetName"
    | "campaignId"
    | "campaignName",
): Promise<string | null> => {
  const lead = await facebookLeadAdsLeadService.findLatestByContact({
    workspaceId: context.contact.workspaceId,
    contactId: context.contact.id,
  })

  return lead?.[key] ?? null
}

/**
 * The ad the contact came from most recently: the click-to-message referral
 * of this inbox or the ad of the latest Lead Ads lead, whichever is newer, so
 * `{{last_ad}}` names the same ad as `{{last_ad_name}}` when the lead is the
 * latest. A referral with no logged touch predates the touch log, which is
 * older than any lead carrying an ad id, so the lead wins then.
 */
const getLastAdId = async (
  context: ContactVariableContext,
): Promise<string | null> => {
  const { contact, contactInbox } = context
  const referralAdId = getReferralValue(contactInbox, "adId")
  const lead = await facebookLeadAdsLeadService.findLatestByContact({
    workspaceId: contact.workspaceId,
    contactId: contact.id,
  })
  const leadAdId = lead?.adId || null
  if (!(referralAdId && contactInbox && lead && leadAdId)) {
    return referralAdId ?? leadAdId
  }

  const referralAt = await contactReferralEventService.findLatestAdTouchAt({
    workspaceId: contact.workspaceId,
    contactId: contact.id,
    contactInboxId: contactInbox.id,
  })
  if (referralAt && referralAt > lead.createdAt) {
    return referralAdId
  }
  return leadAdId
}

export const getSystemFieldValue = async (
  context: ContactVariableContext & Pick<ReplaceVariableProps, "pipelineItems">,
  key: SystemFieldType,
): Promise<string | null> => {
  const { contact, contactInbox, workspace } = context
  const timezone = getTimezone(context)
  // Timestamps tied to a specific contact (when they subscribed, were last seen)
  // read in the contact's own timezone, falling back to the workspace timezone
  // (then UTC). `timezone` above stays workspace-first for workspace-scoped
  // values like current_time. See getContactTimezone.
  const contactTimezone = getContactTimezone(context)

  switch (key) {
    case systemFieldTypes.enum.email:
      return contact.email
    case systemFieldTypes.enum.phone:
      return contact.phoneNumber
    case systemFieldTypes.enum.first_name:
      return contact.firstName
    case systemFieldTypes.enum.last_name:
      return contact.lastName
    case systemFieldTypes.enum.full_name:
      // The name as the channel or a member gave it; the database keeps it in
      // step with first/last (never join them here: word order differs).
      return contact.fullName ?? ""
    case systemFieldTypes.enum.profile_pic:
      return await resolveVariableContactAvatarUrl(context)
    case systemFieldTypes.enum.gender:
      // Salutation follows the workspace language, not the contact's own
      // locale: a Vietnamese workspace greets every contact as Anh/Chị, and
      // everything else renders English (see resolveGenderLabel).
      return resolveGenderLabel(workspace?.language, contact.gender)
    case systemFieldTypes.enum.user_country:
      return contact.country
    case systemFieldTypes.enum.user_state:
      return contact.state
    case systemFieldTypes.enum.user_city:
      return contact.city
    case systemFieldTypes.enum.locale:
      return contact.locale
    case systemFieldTypes.enum.locale2:
      return contact.locale?.split(LOCALE_SEPARATOR_RE)[0] ?? null
    case systemFieldTypes.enum.timezone:
      return offsetFromStoredTimezone(contact.timezone)
    case systemFieldTypes.enum.language:
      return (
        contactInbox?.language ?? languageFromLocale(contact.locale) ?? null
      )
    case systemFieldTypes.enum.user_id:
      return contact.id
    case systemFieldTypes.enum.subscribed_date:
      return formatDate(contactInbox?.createdAt, contactTimezone)
    case systemFieldTypes.enum.last_seen:
      return formatDateTime(contactInbox?.contactLastReadAt, contactTimezone)
    case systemFieldTypes.enum.last_opportunity_id:
      // The context's loader shares one query per render; without one, read it.
      return await (context.pipelineItems?.lastItemId() ??
        loadLastPipelineItemId({
          workspaceId: contact.workspaceId,
          contactId: contact.id,
        }))
    case systemFieldTypes.enum.last_input:
      return await getContactLastInput(contact.id)
    case systemFieldTypes.enum.last_input_type:
      return await getContactLastInputType(contact.id)
    // The stored column the "Last user input type" contact filter reads, so
    // the variable and the filter agree (`storyMention`, `reel`).
    case systemFieldTypes.enum.last_user_input_type:
      return contactInbox?.lastUserInputType ?? null
    case systemFieldTypes.enum.last_text_input:
      return await getContactLastTextInput(contact.id)
    case systemFieldTypes.enum.last_call_recorded:
      return await getContactLastCallRecording(contact.id)
    case systemFieldTypes.enum.last_call_transcript:
      return await getContactLastCallTranscript(contact.id)
    case systemFieldTypes.enum.conversation_summary:
      return (await getConversationInsights(context))?.summary ?? null
    case systemFieldTypes.enum.conversation_next_action:
      return (await getConversationInsights(context))?.nextAction ?? null
    case systemFieldTypes.enum.conversation_outcome: {
      const insights = await getConversationInsights(context)
      return insights
        ? intelligenceOutcomeLabel(workspace?.language, insights.outcome)
        : null
    }
    case systemFieldTypes.enum.conversation_intents: {
      const intents = (await getConversationInsights(context))?.intents
      return intents?.length ? intents.join(", ") : null
    }
    case systemFieldTypes.enum.user_channel:
      return capitalizeFirstLetter(
        contactInbox?.channel ??
          (await findPrimaryContactChannel(contact.id, contact.workspaceId)),
      )
    case systemFieldTypes.enum.user_tags:
      return await listContactTagsString(contact.id)
    case systemFieldTypes.enum.user_hash: {
      if (!contactInbox) {
        return null
      }
      return await signUserHash({
        sourceId: contactInbox.sourceId,
        contactInboxId: contactInbox.id,
      })
    }
    case systemFieldTypes.enum.minigame_play_token: {
      if (!contactInbox) {
        return null
      }
      return await signMinigamePlayToken({
        workspaceId: contact.workspaceId,
        contactId: contact.id,
        contactInboxId: contactInbox.id,
      })
    }
    case systemFieldTypes.enum.leaderboard_view_token: {
      if (!contactInbox) {
        return null
      }
      return await signLeaderboardViewToken({
        workspaceId: contact.workspaceId,
        contactId: contact.id,
        contactInboxId: contactInbox.id,
      })
    }
    case systemFieldTypes.enum.referral_name:
      return await getLeaderboardReferrerName(contact.id, contact.workspaceId)
    case systemFieldTypes.enum.mini_app_token:
      return await signMiniAppToken({
        workspaceId: contact.workspaceId,
        contactId: contact.id,
      })
    // The conversation is resolved when the order is placed, from the
    // contact's latest one; the token only has to say who the customer is.
    case systemFieldTypes.enum.shop_token:
      return await signShopToken({
        workspaceId: contact.workspaceId,
        contactId: contact.id,
        contactInboxId: contactInbox?.id ?? null,
        conversationId: null,
      })
    case systemFieldTypes.enum.workspace_id:
      return contact.workspaceId
    case systemFieldTypes.enum.user_source:
      return formatContactSource(contactInbox?.source, contactInbox?.channel)
    case systemFieldTypes.enum.assigned_admin_name:
      return await resolveAssigneeName(contact.id, contact.workspaceId)
    case systemFieldTypes.enum.assigned_admin_email:
      return await resolveAssigneeEmail(contact.id, contact.workspaceId)
    case systemFieldTypes.enum.assigned_admin_id:
      return await resolveAssigneeId(contact.id, contact.workspaceId)
    case systemFieldTypes.enum.current_user_time:
      return formatWithFallback(
        new Date(),
        getContactTimezone(context),
        DATE_TIME_FORMAT,
      )
    case systemFieldTypes.enum.chat_history:
      return await getChatHistory(contact.id, 50)
    case systemFieldTypes.enum.chat_history_large:
      return await getChatHistory(contact.id, 200)
    case systemFieldTypes.enum.chat_history_details:
      return await getChatHistory(contact.id, 50, true)
    case systemFieldTypes.enum.chat_history_details_large:
      return await getChatHistory(contact.id, 200, true)
    case systemFieldTypes.enum["ai.queued.messages"]:
      return await getQueuedMessages(context)
    case systemFieldTypes.enum.user_notes:
      return await listContactNotesString(contact.id, contact.workspaceId)
    case systemFieldTypes.enum.avatar:
      return await resolveVariableContactAvatarUrl(context)
    case systemFieldTypes.enum.current_time:
      return formatWithFallback(new Date(), timezone, DATE_TIME_FORMAT)
    case systemFieldTypes.enum.workspace_name:
    case systemFieldTypes.enum.account_name:
      return workspace?.name ?? null
    case systemFieldTypes.enum.account_id:
      return contact.workspaceId
    case systemFieldTypes.enum.account_image:
      return await toPublicStorageUrl(
        getWorkspaceLogo(context),
        contact.workspaceId,
      )
    case systemFieldTypes.enum.page_user_name:
    case systemFieldTypes.enum.inbox_link:
    case systemFieldTypes.enum.ig_user_name:
    case systemFieldTypes.enum.ig_followers:
    case systemFieldTypes.enum.ig_verified:
    case systemFieldTypes.enum.ig_follow_business:
    case systemFieldTypes.enum.ig_business_follow_user:
    case systemFieldTypes.enum.timezone_name:
    case systemFieldTypes.enum.fb_chat_link:
    case systemFieldTypes.enum.user_code:
    case systemFieldTypes.enum.webchat:
    case systemFieldTypes.enum.wa_user_id:
    case systemFieldTypes.enum.wa_user_name:
      return await getIntegrationField(
        contact,
        key,
        contactInbox,
        context.conversation?.id,
      )
    case systemFieldTypes.enum.me:
      if (workspace && isWorkspaceScheduledForDeletion(workspace)) {
        return null
      }
      return await getIntegrationField(
        contact,
        key,
        contactInbox,
        context.conversation?.id,
      )
    case systemFieldTypes.enum.last_ref:
      return contact.ref ?? contactInbox?.referral?.ref ?? null
    case systemFieldTypes.enum.last_interaction:
      return formatDateTime(contactInbox?.lastIncomingMessageAt, timezone)
    case systemFieldTypes.enum.last_user_note:
      return await getLatestContactNoteString(contact.id, contact.workspaceId)
    case systemFieldTypes.enum.member_name:
      return await resolveAssigneeName(contact.id, contact.workspaceId)
    case systemFieldTypes.enum.team_name:
      return await getAssignedTeamName(contact.id)
    case systemFieldTypes.enum.admin_name:
      return await getFlowSenderValue(context, resolveSenderName)
    case systemFieldTypes.enum.admin_team_name:
      return await getFlowSenderValue(context, listSenderTeamNames)
    // No upstream tracking yet — intentionally null
    case systemFieldTypes.enum.last_order:
      return null
    // Always an empty string, for a template slot that must stay blank.
    case systemFieldTypes.enum.empty:
      return ""
    // `last_btt_title` is a legacy spelling of `last_btn_title`; the alias
    // lets imported flows resolve it.
    case systemFieldTypes.enum.last_btn_title:
    case systemFieldTypes.enum.last_btt_title:
      return contactInbox?.lastBtnTitle ?? null
    case systemFieldTypes.enum.consecutive_failed_reply:
      return contactInbox
        ? String(contactInbox.consecutiveFailedReply ?? 0)
        : null
    case systemFieldTypes.enum.user_external_id:
      return contactInbox?.sourceId ?? null
    case systemFieldTypes.enum.webchat_parent_url:
      return contactInbox?.webchatParentUrl ?? null
    // User-created workspace API tokens are hash-only and shown exactly once
    // at generation, so they can never back this field. `{{api_key}}`
    // resolves instead to the workspace's system-managed default token
    // (WorkspaceApiToken.isDefault), which additionally carries an
    // AES-GCM-encrypted copy recoverable server-side — see
    // workspaceApiTokenService.resolveDefaultTokenPlaintext. A workspace
    // that predates this model gets its default token lazily minted (or its
    // legacy plaintext migrated forward from the deprecated
    // Workspace.token) on first resolve.
    // `page_api_key` is a legacy spelling of `api_key`.
    case systemFieldTypes.enum.api_key:
    case systemFieldTypes.enum.page_api_key:
      if (workspace && isWorkspaceScheduledForDeletion(workspace)) {
        return null
      }
      // Mirrors the `default:` branch below: a decrypt failure (rotated
      // ENCRYPTION_KEY_PREV, corrupted blob, AAD mismatch) must degrade this
      // field to null instead of failing the whole message render.
      try {
        return await workspaceApiTokenService.resolveDefaultTokenPlaintext({
          workspaceId: contact.workspaceId,
        })
      } catch (err) {
        logger.error(
          { err, workspaceId: contact.workspaceId },
          "Failed to resolve {{api_key}} default token plaintext",
        )
        return null
      }
    case systemFieldTypes.enum.last_ad:
      return await getLastAdId(context)
    case systemFieldTypes.enum.last_ctwa:
      return getReferralValue(contactInbox, "ctwaClid")
    // Unlike `last_ad`, these read the contact's ad touch log, so they span
    // every inbox and every ad the contact came from, not just the latest.
    case systemFieldTypes.enum.ad_ids:
      return await listContactAdIdsString(contact.id, contact.workspaceId)
    case systemFieldTypes.enum.ad_id:
      return await getFirstContactAdId(contact.id, contact.workspaceId)
    case systemFieldTypes.enum.last_ad_source_url:
      return getReferralValue(contactInbox, "sourceUrl")
    case systemFieldTypes.enum.last_ad_source_platform:
      return getReferralValue(contactInbox, "sourcePlatform")
    // Meta's `ad_title` and WhatsApp's `headline` both land in `adTitle`.
    case systemFieldTypes.enum.last_ad_headline:
      return getReferralValue(contactInbox, "adTitle")
    // Only WhatsApp Click-to-WhatsApp referrals carry an ad body.
    case systemFieldTypes.enum.last_ad_body:
      return getReferralValue(contactInbox, "adBody")
    case systemFieldTypes.enum.last_fb_comment:
      return (await getLastUserComment(context))?.text ?? null
    case systemFieldTypes.enum.last_post_id: {
      const message = await getLastUserComment(context)
      return getCommentMessagePostId(message)
    }
    case systemFieldTypes.enum.last_comment_id:
      return (await getLastUserComment(context))?.sourceId ?? null
    case systemFieldTypes.enum.last_story_id:
      return contactInbox?.lastStoryId ?? null
    case systemFieldTypes.enum.total_new_tagged:
      return getContactTagCount(contact, "totalNewTagged")
    case systemFieldTypes.enum.total_tagged:
      return getContactTagCount(contact, "totalTagged")
    case systemFieldTypes.enum.last_latitude:
      return getContactLocationValue(contact, "latitude")
    case systemFieldTypes.enum.last_longitude:
      return getContactLocationValue(contact, "longitude")
    case systemFieldTypes.enum.last_error_log:
      return contactInbox?.lastErrorLog ?? null
    case systemFieldTypes.enum.last_outbound_message_at:
      return formatDateTime(contactInbox?.lastOutboundMessageAt, timezone)
    case systemFieldTypes.enum.last_commented_post_text: {
      const message = await getLastUserComment(context)
      const postId = getCommentMessagePostId(message)
      return await getLastCommentedPostText(contactInbox, postId)
    }
    case systemFieldTypes.enum.last_step:
      return await getFlowStepValue(context, "lastStep")
    case systemFieldTypes.enum.current_step:
      return await getFlowStepValue(context, "currentStep")
    case systemFieldTypes.enum.booking_id:
      return (await getAppointment(context))?.id ?? null
    case systemFieldTypes.enum.booking_calendar:
      return (await getAppointment(context))?.calendar.name ?? null
    case systemFieldTypes.enum.booking_date: {
      const appointment = await getAppointment(context)
      return formatDateTime(
        appointment?.startAt,
        appointment?.inviteeTimezone ?? contactTimezone,
      )
    }
    case systemFieldTypes.enum.last_input_failure:
      return contactInbox?.lastInputFailure ?? null
    case systemFieldTypes.enum.last_points:
      return await getLastQuestionnairePoints(context)
    case systemFieldTypes.enum.last_lead_id:
      return await getLatestLeadValue(context, "leadgenId")
    case systemFieldTypes.enum.last_form_id:
      return await getLatestLeadValue(context, "formId")
    case systemFieldTypes.enum.last_form_name:
      return await getLatestLeadValue(context, "formName")
    case systemFieldTypes.enum.last_adgroup_id:
      return await getLatestLeadValue(context, "adgroupId")
    case systemFieldTypes.enum.last_ad_name:
      return await getLatestLeadValue(context, "adName")
    case systemFieldTypes.enum.last_adset_id:
      return await getLatestLeadValue(context, "adsetId")
    case systemFieldTypes.enum.last_adset_name:
      return await getLatestLeadValue(context, "adsetName")
    case systemFieldTypes.enum.last_campaign_id:
      return await getLatestLeadValue(context, "campaignId")
    case systemFieldTypes.enum.last_campaign_name:
      return await getLatestLeadValue(context, "campaignName")
    case systemFieldTypes.enum.booking_link: {
      const appointment = await getAppointment(context)
      if (!appointment) {
        return null
      }
      const { appUrl } = await resolveTenantSettings({
        workspaceId: contact.workspaceId,
      })
      const token = await signAppointmentScheduleToken({
        appointmentId: appointment.id,
        workspaceId: appointment.workspaceId,
        contactId: appointment.contactId,
        conversationId: appointment.conversationId ?? undefined,
      })
      return buildAppointmentUrl(appUrl, "/booking/schedule", token)
    }
    default: {
      // Adding a systemFieldTypes value without a case above fails to compile
      // here. If one ever reaches runtime it must not take a message down, so
      // it degrades to null (an empty substitution) and reports itself.
      const unhandled: never = key
      logger.error(`Unhandled system field: ${String(unhandled)}`)
      return null
    }
  }
}
