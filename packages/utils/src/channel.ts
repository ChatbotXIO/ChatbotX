import { z } from "zod"

/**
 * The channels a workspace can talk to a contact through.
 *
 * See this package's README ("Exception: cross-cutting product enums") for why
 * a product enum lives in a generic-utils package: `@chatbotx.io/flow-config`
 * needs it without depending on `@chatbotx.io/database`. Before this move those
 * tables had to fall back to `Record<string, ...>`, so a typo'd or renamed
 * channel silently missed its entry instead of failing to compile.
 *
 * `@chatbotx.io/database/partials` re-exports this, so the many existing
 * importers there keep working unchanged.
 *
 * Adding a value here cascades: grep for `Record<ChannelType` and fix every
 * exhaustive map before assuming the build is green.
 */
export const channelTypes = z.enum([
  "omnichannel",
  "webchat",
  "messenger",
  "whatsapp",
  "zalo",
  "zaloPersonal",
  "smtp",
  "telegram",
  "instagram",
  "threads",
  "tiktok",
  "tiktokPersonal",
  "line",
  "api",
  "voice",
  "sms",
])

export type ChannelType = z.infer<typeof channelTypes>

/**
 * Channels Meta ads attribution (CTWA/CTM/CTID) exists for — the subset of
 * `channelTypes` with an ads conversion pipeline (referral capture →
 * conversion rules → CAPI). Lives here for the same reason as `channelTypes`
 * (see the comment above): `@chatbotx.io/database` (contact-filter queries),
 * `@chatbotx.io/business` (ads-conversion channel maps), and the builder
 * (analytics/filter schemas) all need the identical list, and the database
 * layer cannot import from business. Each layer derives its own stricter
 * type from this (e.g. business `AdsEligibleChannel` re-checks it against
 * the DB `AdsConversionChannel` enum via `satisfies`).
 *
 * Adding a channel here cascades: every `satisfies Record<AdsEligibleChannel,
 * ...>` map in `@chatbotx.io/business/ads-conversion/channel-fields` (and its
 * consumers) fails to compile until the new channel is threaded through.
 */
export const adsEligibleChannelTypes = z.enum([
  "whatsapp",
  "messenger",
  "instagram",
])

export type AdsEligibleChannelType = z.infer<typeof adsEligibleChannelTypes>

/**
 * The ads-eligible channels whose attribution keys on Meta's ad-referral
 * webhook fields (`referral.ad_id` + `referral.source === "ADS"`) instead of
 * a click id (`ctwa_clid`, WhatsApp-only).
 */
export const adReferralChannelTypes = z.enum(["messenger", "instagram"])

export type AdReferralChannelType = z.infer<typeof adReferralChannelTypes>

/**
 * The legacy/DB-default ads-conversion channel: every `AdsConversionEvent`
 * row created before Phase 2 generalization (messenger/instagram support)
 * was implicitly WhatsApp, and the DB column still defaults to it. Callers
 * that accept an optional `channel` and need "omitted = whatsapp" behavior
 * (query filters, insert conflict-target selection, analytics schema
 * defaults) fall back to this constant instead of a repeated `"whatsapp"`
 * literal.
 */
export const DEFAULT_ADS_CONVERSION_CHANNEL: AdsEligibleChannelType = "whatsapp"

/**
 * Static, presentation-agnostic facts about a channel that the create picker
 * and settings screens both need. This is the single source of truth for
 * "which channels can a user create/manage and in what order" — it replaces
 * what used to be separately hardcoded `ChannelType[]` literals in
 * `inbox-select-card.tsx` and `settings/channels/layout.tsx`.
 *
 * Being a `Record<ChannelType, ...>`, adding a value to `channelTypes` forces
 * a compile error here until an entry is added — the same exhaustiveness
 * guarantee `INBOX_ICON_CONFIG` already relies on, so a new channel can never
 * silently go missing from the picker or the settings accordion the way the
 * old plain-array lists allowed.
 *
 * `order` is a deliberate product-priority order — whatsapp, messenger,
 * instagram, tiktok, telegram, zalo, webchat, then smtp (Email), then api —
 * rather than alphabetical or either legacy list's order: the create picker
 * (`whatsapp, messenger, instagram, zalo, tiktok, telegram, webchat`) and the
 * settings accordion (`whatsapp, messenger, instagram, zalo, telegram,
 * tiktok, webchat, smtp`) already disagreed with each other before this
 * registry existed. `omnichannel` (the non-connectable fallback) always
 * sorts last.
 */
export type ChannelCapability = {
  /** Shown as an option on the "create new channel" picker. */
  creatable: boolean
  /** Gets a row in the workspace settings channels accordion. */
  manageable: boolean
  /**
   * Whether creating this channel requires a resolved platform credential
   * first (OAuth-style channels). `false` for self-serve channels
   * (telegram, webchat) that never gate on `platformCredentialService`.
   */
  requiresCredential: boolean
  /** Relative display order in the picker and the settings accordion. */
  order: number
  /**
   * Whether the channel carries voice calls — gates call-only navigation (the
   * Calls page entry). Being part of this exhaustive record means a future
   * calling channel fails to compile until it declares its answer here.
   */
  callable: boolean
  /**
   * Delivery receipts the channel reports back after a send: `read` when it
   * says the contact opened the message, `failed` when it says the send did
   * not arrive. Verified per provider, so a webhook subscriber is only
   * promised events a channel can actually produce.
   */
  messageReceipts: { read: boolean; failed: boolean }
}

export const CHANNEL_CAPABILITIES: Record<ChannelType, ChannelCapability> = {
  whatsapp: {
    creatable: true,
    manageable: true,
    requiresCredential: true,
    order: 1,
    callable: true,
    messageReceipts: { read: true, failed: true },
  },
  messenger: {
    creatable: true,
    manageable: true,
    requiresCredential: true,
    order: 2,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  instagram: {
    creatable: true,
    manageable: true,
    requiresCredential: true,
    order: 3,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  threads: {
    creatable: true,
    manageable: true,
    requiresCredential: true,
    order: 4,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  tiktok: {
    creatable: true,
    manageable: true,
    requiresCredential: true,
    order: 5,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  // A personal TikTok account connected by QR scan; sits right after TikTok.
  tiktokPersonal: {
    creatable: true,
    manageable: true,
    requiresCredential: false,
    order: 5.5,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  telegram: {
    creatable: true,
    manageable: true,
    requiresCredential: false,
    order: 6,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  zalo: {
    creatable: true,
    manageable: true,
    requiresCredential: true,
    order: 8,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  line: {
    creatable: true,
    manageable: true,
    requiresCredential: false,
    order: 7,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  // A personal Zalo account connected by QR scan; sits right after Zalo OA.
  zaloPersonal: {
    creatable: true,
    manageable: true,
    requiresCredential: false,
    order: 8.5,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  webchat: {
    creatable: true,
    manageable: true,
    requiresCredential: false,
    order: 9,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  smtp: {
    creatable: false,
    manageable: true,
    requiresCredential: false,
    order: 10,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  api: {
    creatable: true,
    manageable: true,
    requiresCredential: false,
    order: 11,
    callable: false,
    messageReceipts: { read: true, failed: true },
  },
  voice: {
    creatable: true,
    manageable: true,
    requiresCredential: false,
    order: 12,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
  sms: {
    creatable: true,
    manageable: true,
    requiresCredential: false,
    order: 12.5,
    callable: false,
    messageReceipts: { read: false, failed: true },
  },
  // Not a real connectable channel — the fallback icon/label for unknown
  // channel strings (see `InboxIcon`'s `isChannelType` guard). Never offered
  // for creation and never given its own settings row.
  omnichannel: {
    creatable: false,
    manageable: false,
    requiresCredential: false,
    order: 13,
    callable: false,
    messageReceipts: { read: false, failed: false },
  },
}

/**
 * Channels offered on the "create new channel" picker, in display order.
 * Derived from `CHANNEL_CAPABILITIES` rather than hardcoded so a new channel
 * type shows up here automatically once its capability entry is filled in.
 */
export const CREATABLE_CHANNELS: ChannelType[] = channelTypes.options
  .filter((channel) => CHANNEL_CAPABILITIES[channel].creatable)
  .sort((a, b) => CHANNEL_CAPABILITIES[a].order - CHANNEL_CAPABILITIES[b].order)

/**
 * Channels with a row in the workspace settings channels accordion, in
 * display order. Still requires a matching `settings/channels/<channel>/page.tsx`
 * route — a filesystem constraint this registry cannot remove — but a missing
 * route now 404s loudly rather than the silent omission a hand-maintained
 * array allowed.
 */
export const MANAGEABLE_CHANNELS: ChannelType[] = channelTypes.options
  .filter((channel) => CHANNEL_CAPABILITIES[channel].manageable)
  .sort((a, b) => CHANNEL_CAPABILITIES[a].order - CHANNEL_CAPABILITIES[b].order)

/**
 * Channels that can produce call history, in display order. Derived from
 * CHANNEL_CAPABILITIES.callable rather than hardcoded so nothing outside that
 * registry has to name a specific channel to answer "can this workspace ever
 * have calls?".
 */
export const CALL_CAPABLE_CHANNELS: ChannelType[] = channelTypes.options
  .filter((channel) => CHANNEL_CAPABILITIES[channel].callable)
  .sort((a, b) => CHANNEL_CAPABILITIES[a].order - CHANNEL_CAPABILITIES[b].order)

/**
 * Channels that support Meta's WhatsApp/Messenger/Instagram "coexistence"
 * mode (running alongside the native app; a `CoexistSyncRun` imports the
 * existing contact/message history once). Subset of `channelTypes`.
 *
 * Lives here for the same reason as `channelTypes` (see the comment above):
 * `packages/database/src/schema/coexist-sync-run.ts` derives its
 * `coexistChannel` pgEnum from these exact values so the database type and
 * this list can never drift, and `@chatbotx.io/business` needs the same list
 * without adding a database dependency.
 */
export const coexistChannels = z.enum([
  "whatsapp",
  "messenger",
  "instagram",
  // Not Meta coexistence: a personal Zalo account's old 1:1 chats, pulled by
  // the account's listener (docs/zalo-personal.md, "Old message sync").
  "zaloPersonal",
  // A personal TikTok account's old 1:1 chats, pulled from TikTok's servers by
  // the account's listener (docs/tiktok-personal.md, "Old message sync").
  "tiktokPersonal",
])

export type CoexistChannel = z.infer<typeof coexistChannels>

/**
 * Same values as `coexistChannels.options`, exposed as a plain array for
 * callers that want that shape directly (e.g. `pgEnum`'s second argument).
 */
export const COEXIST_CHANNELS = coexistChannels.options

/** Whether a channel string is one of the coexist-eligible channels. */
export const isCoexistChannel = (
  channel: string | null | undefined,
): channel is CoexistChannel =>
  channel != null && (COEXIST_CHANNELS as readonly string[]).includes(channel)

/**
 * Channels that support the Automatic Customer Scan (walking a channel's
 * conversation/follower list to import existing contacts that never
 * messaged first). Subset of `channelTypes`.
 *
 * Lives here for the same reason as `channelTypes`/`coexistChannels` (see the
 * comments above): `@chatbotx.io/business`'s scan channel registry and
 * `packages/database`'s scan queries need the same list without adding a
 * database dependency.
 */
export const contactScanChannels = z.enum(["messenger", "instagram"])

export type ContactScanChannel = z.infer<typeof contactScanChannels>

/**
 * Same values as `contactScanChannels.options`, exposed as a plain array for
 * callers that want that shape directly.
 */
export const CONTACT_SCAN_CHANNELS = contactScanChannels.options

/** Whether a channel string is one of the contact-scan-eligible channels. */
export const isContactScanChannel = (
  channel: string | null | undefined,
): channel is ContactScanChannel =>
  channel != null &&
  (CONTACT_SCAN_CHANNELS as readonly string[]).includes(channel)

/**
 * Channels whose conversation thread the inbox can read back from the provider
 * ("sync messages", and the automatic read-back of an ad's own replies).
 * Subset of `channelTypes`.
 */
export const messageResyncChannels = z.enum(["messenger", "instagram"])

export type MessageResyncChannel = z.infer<typeof messageResyncChannels>

/** Whether a channel string is one the inbox can read back. */
export const isMessageResyncChannel = (
  channel: string | null | undefined,
): channel is MessageResyncChannel =>
  channel != null &&
  (messageResyncChannels.options as readonly string[]).includes(channel)

/**
 * Channels whose own posts the Posts menu lists. Subset of `channelTypes`:
 * Instagram covers both its login flavours, which collapse to one channel.
 */
export const postManagementChannels = z.enum([
  "messenger",
  "instagram",
  "threads",
  "tiktok",
])

export type PostManagementChannel = z.infer<typeof postManagementChannels>

export const POST_MANAGEMENT_CHANNELS = postManagementChannels.options

export const isPostManagementChannel = (
  channel: string | null | undefined,
): channel is PostManagementChannel =>
  channel != null &&
  (POST_MANAGEMENT_CHANNELS as readonly string[]).includes(channel)

/**
 * Channels whose own posts the background sync reads into `ChannelPost`: the
 * Posts menu channels, plus channels whose posts are only read so an agent can
 * send one to a contact (`channelPostShare`), such as Zalo OA articles. The
 * extra ones have no comments and are not listed by the Posts menu.
 */
export const postSyncChannels = z.enum([
  ...postManagementChannels.options,
  "zalo",
])

export type PostSyncChannel = z.infer<typeof postSyncChannels>

export const POST_SYNC_CHANNELS = postSyncChannels.options

export const isPostSyncChannel = (
  channel: string | null | undefined,
): channel is PostSyncChannel =>
  channel != null && (POST_SYNC_CHANNELS as readonly string[]).includes(channel)

/**
 * Where a channel's comment count comes from. `platform`: the channel's API
 * reports it (listing, single read, batch read) and the stored count is
 * whatever the last read said. `webhook`: the API does not report it, so
 * ChatbotX counts each new stored comment itself and a platform read never
 * touches the count.
 */
export const commentCountSources = z.enum(["platform", "webhook"])
export type CommentCountSource = z.infer<typeof commentCountSources>

/** What a channel's post listing reports, so the UI and the sync never guess. */
export type PostChannelCapability = {
  /**
   * The listing can name the individual who created a post. Only Facebook
   * does (`admin_creator`, when the Page has several admins); on the other
   * channels a post belongs to the connected account itself.
   */
  author: boolean
  /**
   * The channel's `post.listComments` handler reads every comment of a post from
   * the platform, so "Read from channel" downloads are offered.
   */
  commentExport: boolean
  /** A comment of this channel can be deleted on the channel from the comments window. */
  commentDelete: boolean
  /** A comment of this channel can be liked on the channel from the comments window. */
  commentLike: boolean
  /** Per-post comment settings (hide, skip) are enforced for this channel's comments. */
  commentSettings: boolean
  /** Where the post's comment count comes from (see {@link commentCountSources}). */
  commentCountSource: CommentCountSource
  /**
   * The comments total this channel reports changed definition (it now counts
   * replies), so the first read of a post measured before the change is a
   * baseline, never a gain. False for a channel whose definition did not change.
   */
  commentTotalRebaseline: boolean
  /** The listing tells live broadcasts apart (`liveStatus`). */
  live: boolean
  /** The channel's `post.getPostsMetrics` handler reads the counts of several posts at once. */
  metricsBatchRead: boolean
}

export const POST_CHANNEL_CAPABILITIES: Record<
  PostManagementChannel,
  PostChannelCapability
> = {
  messenger: {
    author: true,
    commentCountSource: "platform",
    commentExport: true,
    commentDelete: true,
    commentLike: true,
    commentSettings: true,
    commentTotalRebaseline: true,
    live: true,
    metricsBatchRead: true,
  },
  // Live stays false for Instagram: only the Facebook-Login connection can
  // list (`live_media`) and end a broadcast; the Instagram-Login connection has
  // no end signal, so a channel-wide flag would promise a lifecycle half of the
  // accounts cannot complete. The Facebook-Login rows still carry `liveStatus`
  // in the public API.
  instagram: {
    author: false,
    commentCountSource: "platform",
    commentExport: true,
    commentDelete: true,
    commentLike: false,
    commentSettings: true,
    commentTotalRebaseline: false,
    live: false,
    metricsBatchRead: true,
  },
  // Threads reports counts only through Insights, one call per post (a
  // permission we do not request), so its comment count is counted at the
  // webhook.
  threads: {
    author: false,
    commentCountSource: "webhook",
    commentExport: true,
    commentDelete: false,
    commentLike: false,
    commentSettings: true,
    commentTotalRebaseline: false,
    live: false,
    metricsBatchRead: false,
  },
  tiktok: {
    author: false,
    commentCountSource: "platform",
    commentExport: true,
    commentDelete: true,
    commentLike: true,
    commentSettings: true,
    commentTotalRebaseline: false,
    live: false,
    metricsBatchRead: true,
  },
}

/**
 * Channels that support conversation routing (thread control: another app
 * such as Meta AI or a partner may own the thread while this app listens on
 * standby). Subset of `channelTypes`.
 *
 * Lives here for the same reason as `channelTypes`/`coexistChannels` (see the
 * comments above): the builder's routing view, the business service and the
 * worker send gate all need the same list without adding a database
 * dependency. A channel joins it once its adapter implements the routing
 * handlers; shared code keys off this set, never a channel name.
 */
export const threadControlChannels = z.enum(["whatsapp", "messenger"])

export type ThreadControlChannel = z.infer<typeof threadControlChannels>

/**
 * Same values as `threadControlChannels.options`, exposed as a plain array for
 * callers that want that shape directly.
 */
export const THREAD_CONTROL_CHANNELS = threadControlChannels.options

/** Whether a channel string is one of the routing-capable channels. */
export const isThreadControlChannel = (
  channel: string | null | undefined,
): channel is ThreadControlChannel =>
  channel != null &&
  (THREAD_CONTROL_CHANNELS as readonly string[]).includes(channel)

/**
 * The rules of the AI hand-over automation (hand a conversation to the
 * channel's AI agent and take it back) that differ per channel, as plain data:
 * shared code looks a channel up here and never branches on its name. A channel
 * joins by adding an entry (it must already be a thread-control channel) and by
 * implementing the bulk thread-control handler in its adapter. Transport limits
 * (batch size, pacing) are not here: the adapter advertises them.
 */
export type AiHandoverChannelPolicy = {
  /**
   * How long after a customer's last message the channel still lets us send
   * them a takeover text (Messenger: Meta's 7-day HUMAN_AGENT window).
   */
  takeoverMessageWindowMs: number
  /** A bulk hand-over to the AI reaches only contacts active within this many days. */
  handToAiActiveWithinDays: number
  /** Longest takeover or return text the channel accepts. */
  messageMaxLength: number
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

export const AI_HANDOVER_CHANNEL_POLICIES = {
  messenger: {
    takeoverMessageWindowMs: 7 * MS_PER_DAY,
    handToAiActiveWithinDays: 30,
    messageMaxLength: 2000,
  },
} as const satisfies Partial<
  Record<ThreadControlChannel, AiHandoverChannelPolicy>
>

/** Channels that can hand a conversation to an AI agent: the keys of the policies. */
export type AiHandoverChannel = keyof typeof AI_HANDOVER_CHANNEL_POLICIES

export const AI_HANDOVER_CHANNELS = Object.keys(
  AI_HANDOVER_CHANNEL_POLICIES,
) as AiHandoverChannel[]

/** The AI hand-over channel for an integration type, or `null` when it has none. */
export const parseAiHandoverChannel = (
  channel: string | null | undefined,
): AiHandoverChannel | null =>
  channel != null && (AI_HANDOVER_CHANNELS as string[]).includes(channel)
    ? (channel as AiHandoverChannel)
    : null

/**
 * The rules of the Meta Business Agent (Meta's AI answering for the business on
 * a channel) that differ per channel, as plain data: shared code looks a channel
 * up here and never branches on its name. A channel joins by adding an entry and
 * an adapter in `packages/business/src/meta-business-agent/adapters`.
 */
export type MetaBusinessAgentChannelPolicy = {
  /** Whether the agent can read the store catalog through an issued connector. */
  supportsStoreConnection: boolean
}

export const META_BUSINESS_AGENT_CHANNEL_POLICIES = {
  whatsapp: { supportsStoreConnection: true },
} as const satisfies Record<string, MetaBusinessAgentChannelPolicy>

/** Channels Meta's AI can answer on: the keys of the policies. */
export type MetaBusinessAgentChannel =
  keyof typeof META_BUSINESS_AGENT_CHANNEL_POLICIES

export const META_BUSINESS_AGENT_CHANNELS = Object.keys(
  META_BUSINESS_AGENT_CHANNEL_POLICIES,
) as MetaBusinessAgentChannel[]

/** The Meta Business Agent channel for an integration type, or `null` when it has none. */
export const parseMetaBusinessAgentChannel = (
  channel: string | null | undefined,
): MetaBusinessAgentChannel | null =>
  channel != null &&
  (META_BUSINESS_AGENT_CHANNELS as string[]).includes(channel)
    ? (channel as MetaBusinessAgentChannel)
    : null

/**
 * Routing channels whose archive auto-releases an owned thread on the channel
 * (a `release` call so the number does not keep the conversation). A channel
 * absent from this set skips the release on archive: nothing is enqueued and no
 * idle state is recorded (Messenger: Meta has no release for a Page-owned
 * thread, and the 24h window ends the thread by itself). Subset of
 * `threadControlChannels`; shared code keys off this set, never a channel name.
 */
export const ARCHIVE_RELEASE_CHANNELS: readonly ThreadControlChannel[] = [
  "whatsapp",
]

/** Whether archiving a contact should release its owned thread on the channel. */
export const supportsArchiveRelease = (
  channel: string | null | undefined,
): channel is ThreadControlChannel =>
  channel != null &&
  (ARCHIVE_RELEASE_CHANNELS as readonly string[]).includes(channel)

/**
 * Display label for a WhatsApp integration in account selects: "name — phone"
 * when the number is known, since a workspace commonly connects several numbers
 * under similar names. One rule for the builder's selects and the Ads reports.
 */
export function formatWhatsappIntegrationLabel(integration: {
  name: string
  displayPhoneNumber: string | null
}): string {
  return integration.displayPhoneNumber
    ? `${integration.name} — ${integration.displayPhoneNumber}`
    : integration.name
}
