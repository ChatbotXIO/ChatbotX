import {
  type ChannelType,
  genderTypes,
  inboxStatuses,
} from "@chatbotx.io/database/partials"
import type { ContactModel } from "@chatbotx.io/database/types"
import type { IncomingContact, IncomingMessage } from "@chatbotx.io/sdk"

/**
 * "Real inbound" = not an echo/outgoing send, and not a non-message row (e.g.
 * an `activity` reaction row). The one definition the worker's profile refresh,
 * its activity tracking and the Google click lookup share.
 */
export const isInboundConversationMessage = (
  incomingMessage: IncomingMessage,
): boolean =>
  incomingMessage.messageType !== "outgoing" &&
  (incomingMessage.type ?? "message") === "message"

/**
 * Where a contact's profile name can come from, per channel. Exhaustive over
 * `ChannelType` (invariant #3: adding a channel is a compile error here until
 * a row is added — the row is the whole decision, callers never branch on
 * the channel name).
 *
 * - `inbound`: how the worker refreshes a nameless existing contact on a real
 *   inbound message. `"channelApi"` reuses the channel's `contact.getProfile`
 *   handler; `"payload"` applies the `IncomingContact` the channel already
 *   parsed from the webhook (no network); `null` = nothing to do.
 * - `onDemand`: the channel has a `contact.getProfile` handler that returns a
 *   name, so the builder can refresh on request and the worker fetches at
 *   creation time (replaces `canGetUserProfileIfNeeded`).
 * - `fullName`: that handler returns the person's full name as the channel
 *   shows it (`displayName`), not only first and last name parts, so a contact
 *   still without one is worth a lookup (`isMissingChannelFullName`).
 */
export const CONTACT_PROFILE_NAME_SOURCES = ["payload", "channelApi"] as const
export type ContactProfileNameSource =
  (typeof CONTACT_PROFILE_NAME_SOURCES)[number]

export type ContactProfileNameCapability = {
  inbound: ContactProfileNameSource | null
  onDemand: boolean
  fullName: boolean
}

export const contactProfileNameCapabilities = {
  messenger: { inbound: "channelApi", onDemand: true, fullName: true },
  instagram: { inbound: "channelApi", onDemand: true, fullName: true }, // direct and via-Facebook; registry dispatch is the app's concern
  zalo: { inbound: "channelApi", onDemand: true, fullName: true },
  zaloPersonal: { inbound: "channelApi", onDemand: true, fullName: true }, // getUserInfo keyed by the contact's Zalo uid
  line: { inbound: "channelApi", onDemand: true, fullName: true }, // GET /v2/bot/profile/{userId}: friends only, keyed by the contact's LINE user id
  telegram: { inbound: "channelApi", onDemand: true, fullName: false }, // getChat keyed by the contact's chat id — identity-safe (payload names a clicking user, not the chat)
  whatsapp: { inbound: "payload", onDemand: false, fullName: false }, // contacts[0].profile.name; no user-profile API
  tiktok: { inbound: null, onDemand: false, fullName: false }, // webhook carries ids only, no profile API
  tiktokPersonal: { inbound: "channelApi", onDemand: true, fullName: true }, // im/user/profile keyed by the contact's TikTok uid
  threads: { inbound: null, onDemand: false, fullName: false }, // comment-only channel: no message webhook parses an IncomingContact, and the integration exposes no contact.getProfile handler
  api: { inbound: "payload", onDemand: false, fullName: false },
  webchat: { inbound: null, onDemand: false, fullName: false },
  smtp: { inbound: null, onDemand: false, fullName: false },
  omnichannel: { inbound: null, onDemand: false, fullName: false },
  voice: { inbound: null, onDemand: false, fullName: false }, // the caller is a phone number; no profile API
  sms: { inbound: null, onDemand: false, fullName: false }, // the texter is a phone number; no profile API
} as const satisfies Record<ChannelType, ContactProfileNameCapability>

export type OnDemandProfileChannel = {
  [K in ChannelType]: (typeof contactProfileNameCapabilities)[K]["onDemand"] extends true
    ? K
    : never
}[ChannelType] // "messenger" | "instagram" | "zalo" | "telegram"

/**
 * Null-safe against a runtime `channel` value outside `ChannelType` — `Inbox`
 * / `ContactInbox`.`channel` is a plain `text()` column (callers cast `as
 * ChannelType`), so a legacy/unknown row must resolve to "no source" instead
 * of throwing a `TypeError` on the missing table row (matches the pre-table
 * `canGetUserProfileIfNeeded`, which returned `false` for anything unknown).
 */
export const resolveInboundProfileNameSource = (
  channel: ChannelType,
): ContactProfileNameSource | null =>
  contactProfileNameCapabilities[channel]?.inbound ?? null

/** Whether the channel's profile lookup returns a full name. Null-safe for an unknown runtime channel. */
export const channelGivesFullName = (channel: ChannelType): boolean =>
  contactProfileNameCapabilities[channel]?.fullName ?? false

/**
 * A contact the channel can name in full but that has no full name stored yet
 * (`displayName`, which only a channel profile or a member sets).
 */
export const isMissingChannelFullName = (
  channel: ChannelType,
  contact: Pick<ContactModel, "displayName">,
): boolean => channelGivesFullName(channel) && !contact.displayName?.trim()

/** The server looks a missing full name up once a day per contact inbox. */
export const FULL_NAME_LOOKUP_CLAIM_SECONDS = 24 * 60 * 60

export const hasOnDemandProfileApi = (
  channel: ChannelType,
): channel is OnDemandProfileChannel =>
  contactProfileNameCapabilities[channel]?.onDemand ?? false

/**
 * A contact's on-demand-capable inboxes whose channel is still connected, most
 * recent `lastMessageAt` first: the one rule the builder's auto refresh, the
 * header button and the explicit refresh share to pick the inbox to look the
 * profile up in (the first one; no fallback to the others). A disconnected
 * inbox cannot be read; one without an `inbox` to tell counts as connected.
 */
export const newestOnDemandInboxes = <
  TContactInbox extends {
    channel: string
    lastMessageAt?: Date | string | null
    inbox?: { status?: string | null } | null
  },
>(
  contactInboxes: readonly TContactInbox[],
): TContactInbox[] =>
  contactInboxes
    .filter(
      (contactInbox) =>
        hasOnDemandProfileApi(contactInbox.channel as ChannelType) &&
        contactInbox.inbox?.status !== inboxStatuses.enum.disconnected,
    )
    .toSorted(
      (a, b) =>
        new Date(b.lastMessageAt ?? 0).getTime() -
        new Date(a.lastMessageAt ?? 0).getTime(),
    )

/** Only channel-API attempts are rate-limited; payload attempts are free. */
export const COOLDOWN_BY_PROFILE_SOURCE = {
  payload: false,
  channelApi: true,
} as const satisfies Record<ContactProfileNameSource, boolean>

/**
 * The exact set of ECMAScript `WhiteSpace` + `LineTerminator` code points
 * `String.prototype.trim()` strips — the same set `hasEmptyProfileName` /
 * `hasProfileName` rely on. Exported as one source of truth so
 * `ContactService.updateIfProfileNameEmpty` can bind it into Postgres'
 * `btrim(text, characters)` instead of drifting from JS's "blank" (plain
 * `btrim(text)` only strips ASCII space). Explicit `\u` escapes, not literal
 * characters, so the code points stay auditable: TAB, LF, VT, FF, CR, SPACE,
 * NBSP, OGHAM SPACE MARK, EN QUAD..HAIR SPACE (U+2000-U+200A), LINE/PARAGRAPH
 * SEPARATOR, NARROW/MEDIUM MATH SPACE, IDEOGRAPHIC SPACE, BOM.
 */
export const PROFILE_NAME_BLANK_CHARACTERS =
  "\u0009\u000A\u000B\u000C\u000D\u0020\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF"

/**
 * `fullName` is what every reader shows (`displayName`, else first + last), so
 * it is empty exactly when the first name, the last name and the full name are
 * all blank. Testing it, not the three columns, lets the builder ask the same
 * question of a contact resource that carries only `fullName`.
 */
export type ContactProfileName = Pick<ContactModel, "fullName">
/** Empty only when there is no name at all — a first, last or full name present means "has a name". */
export const hasEmptyProfileName = (contact: ContactProfileName): boolean =>
  !contact.fullName?.trim()

/**
 * Contact columns a channel profile may write. `fullName` is computed by the
 * Contact triggers from `displayName` (else first + last) — never written.
 */
export type ContactProfileUpdate = Partial<
  Pick<
    ContactModel,
    | "firstName"
    | "lastName"
    | "displayName"
    | "avatar"
    | "locale"
    | "timezone"
    | "gender"
  >
>

/**
 * Seven fixed columns, so a direct literal beats a mapper table + loop.
 * `undefined` values are dropped (conditional spread) so a channel lacking
 * `pages_user_locale`/`timezone`/`gender` never clobbers existing data.
 * `gender` is validated with the DB enum, not cast. A blank `displayName` is
 * dropped like a missing one; a kept one is trimmed the way JavaScript trims,
 * which Postgres' `btrim` does not match.
 */
export const buildContactProfileUpdate = (
  profile: IncomingContact,
): ContactProfileUpdate => {
  const gender = genderTypes.safeParse(profile.gender).data
  const displayName = profile.displayName?.trim()
  return {
    ...(profile.firstName !== undefined && { firstName: profile.firstName }),
    ...(profile.lastName !== undefined && { lastName: profile.lastName }),
    ...(displayName && { displayName }),
    ...(profile.avatar !== undefined && { avatar: profile.avatar }),
    ...(profile.locale !== undefined && { locale: profile.locale }),
    ...(profile.timezone !== undefined && { timezone: profile.timezone }),
    ...(gender !== undefined && { gender }),
  }
}

/** A refresh only counts when the channel returned a usable name. */
export const hasProfileName = (update: ContactProfileUpdate): boolean =>
  Boolean(
    update.firstName?.trim() || update.lastName?.trim() || update.displayName,
  )

/**
 * Channels whose profile API answers with a name but no gender, locale or
 * timezone until the contact messages the page. Messenger: a contact created
 * from a comment or an ad click gets only the public profile.
 */
const LATE_PROFILE_DETAILS_CHANNELS: ReadonlySet<ChannelType> = new Set([
  "messenger",
])

/**
 * Whether one more profile lookup may fill the contact's details. One known
 * detail is enough to leave the contact alone.
 */
export const isMissingLateProfileDetails = (
  channel: ChannelType,
  contact: Pick<ContactModel, "gender" | "locale" | "timezone">,
): boolean =>
  LATE_PROFILE_DETAILS_CHANNELS.has(channel) &&
  !(contact.gender || contact.locale || contact.timezone)
