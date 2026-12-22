import type { ChannelType } from "@chatbotx.io/database/partials"
import { channelTypes } from "@chatbotx.io/database/partials"
import { CONTACT_IDENTIFIER_FILTERS } from "@chatbotx.io/utils/contact-identifier"
import {
  AtSignIcon,
  FingerprintIcon,
  type LucideIcon,
  UserCheckIcon,
  UsersIcon,
} from "lucide-react"
import type { ContactInboxResource } from "../../contact-inboxes/schema/resource"
import type { ContactInboxProfile } from "../schema/query"
import type { ContactEditableField } from "../schema/resource"
import { identityHint } from "./channel-identity"

type Translate = (key: string) => string
type FormatNumber = (value: number) => string

/** Everything a row formatter may need; built by the caller from next-intl. */
export type ScopedIdentityFormatContext = {
  t: Translate
  formatNumber: FormatNumber
}

/** Placeholder shown when a supported value was never captured (null). */
export const UNKNOWN_VALUE_PLACEHOLDER = "—"

type ScopedIdentityKey =
  | "sourceUserId"
  | "sourceUsername"
  | "followsBusiness"
  | "followerCount"

export type ScopedIdentityValue = ContactInboxResource[ScopedIdentityKey]

type ScopedIdentityRowConfig = {
  key: ScopedIdentityKey
  icon: LucideIcon
  labelKey: string
  /**
   * Turns the raw column value into display text. Return null for "unknown".
   * Omitted: the value is shown as-is when it is a non-empty string.
   */
  format?: (
    value: ScopedIdentityValue,
    context: ScopedIdentityFormatContext,
  ) => string | null
  /**
   * What to do with a null/unknown value. "hide" omits the row, "placeholder"
   * shows UNKNOWN_VALUE_PLACEHOLDER. Defaults to "hide".
   */
  whenUnknown?: "hide" | "placeholder"
}

/** Boolean -> Yes/No. null/undefined stays unknown; false is a real answer. */
export const formatYesNo = (
  value: ScopedIdentityValue,
  { t }: ScopedIdentityFormatContext,
): string | null => {
  if (typeof value !== "boolean") {
    return null
  }
  return t(value ? "fields.channelProfile.yes" : "fields.channelProfile.no")
}

/** Count -> localized number. null/undefined stays unknown; 0 is a real count. */
export const formatCount = (
  value: ScopedIdentityValue,
  { formatNumber }: ScopedIdentityFormatContext,
): string | null =>
  typeof value === "number" && Number.isFinite(value)
    ? formatNumber(value)
    : null

const followRow = (
  labelKey: string,
  whenUnknown?: ScopedIdentityRowConfig["whenUnknown"],
): readonly ScopedIdentityRowConfig[] => [
  {
    key: "followsBusiness",
    icon: UserCheckIcon,
    labelKey,
    format: formatYesNo,
    ...(whenUnknown && { whenUnknown }),
  },
]

// Both Instagram logins (Instagram Login and Facebook Login) store their
// contact inboxes under the single `instagram` ChannelType and fill these
// columns from the same IG User Profile API fields.
const instagramProfileRows: readonly ScopedIdentityRowConfig[] = [
  ...followRow("fields.channelProfile.followsBusiness", "placeholder"),
  {
    key: "followerCount",
    icon: UsersIcon,
    labelKey: "fields.channelProfile.followerCount",
    format: formatCount,
    whenUnknown: "placeholder",
  },
]

/**
 * Per-channel display config for the channel-scoped columns on ContactInbox.
 * Labels are channel-branded, so each channel that populates these columns
 * declares its own rows here — adding a channel is one config entry, no
 * branching.
 */
export const scopedIdentityRowsByChannel: Partial<
  Record<ChannelType, readonly ScopedIdentityRowConfig[]>
> = {
  [channelTypes.enum.whatsapp]: [
    {
      key: "sourceUserId",
      icon: FingerprintIcon,
      labelKey: CONTACT_IDENTIFIER_FILTERS.whatsappBsuid.kind.labelKey,
    },
    {
      key: "sourceUsername",
      icon: AtSignIcon,
      labelKey: "fields.waUserName.label",
    },
  ],
  [channelTypes.enum.instagram]: instagramProfileRows,
  // Zalo: whether they follow the Official Account.
  [channelTypes.enum.zalo]: followRow(
    "fields.channelProfile.followsOfficialAccount",
    "placeholder",
  ),
  // A personal Zalo account has friends, not followers: `isFr` is stored in
  // the same follow column.
  [channelTypes.enum.zaloPersonal]: followRow(
    "fields.channelProfile.isFriend",
    "placeholder",
  ),
  // LINE/TikTok follow facts come from events; hide unknown values.
  [channelTypes.enum.line]: followRow("fields.channelProfile.addedAsFriend"),
  [channelTypes.enum.tiktok]: followRow(
    "fields.channelProfile.followsBusiness",
  ),
}

const defaultFormat = (value: ScopedIdentityValue): string | null =>
  typeof value === "string" && value.length > 0 ? value : null

/**
 * The contact inbox with its channel profile facts taken from the contact
 * read (live for a channel that is read live, else stored) once it has answered; until then
 * the stored values the conversation carries stand in.
 */
export const applyContactInboxProfile = (
  contactInbox: ContactInboxResource | undefined,
  profiles: readonly ContactInboxProfile[] | undefined,
): ContactInboxResource | undefined => {
  const profile = profiles?.find(
    (candidate) => candidate.contactInboxId === contactInbox?.id,
  )
  if (!(contactInbox && profile)) {
    return contactInbox
  }
  return {
    ...contactInbox,
    followsBusiness: profile.followsBusiness,
    followerCount: profile.followerCount,
  }
}

export const buildScopedIdentityFields = (
  contactInbox: ContactInboxResource | undefined,
  context: ScopedIdentityFormatContext,
): ContactEditableField[] => {
  const { t } = context
  const parsedChannel = channelTypes.safeParse(contactInbox?.channel)
  if (!(contactInbox && parsedChannel.success)) {
    return []
  }
  const rows = scopedIdentityRowsByChannel[parsedChannel.data] ?? []
  return rows.flatMap((row): ContactEditableField[] => {
    const formatted = (row.format ?? defaultFormat)(
      contactInbox[row.key],
      context,
    )
    const value =
      formatted ??
      (row.whenUnknown === "placeholder" ? UNKNOWN_VALUE_PLACEHOLDER : null)
    if (!value) {
      return []
    }
    return [
      {
        key: row.key,
        icon: row.icon,
        label: t(row.labelKey),
        description: identityHint(row.labelKey, t),
        value,
        type: "shortText",
        readOnly: true,
      },
    ]
  })
}
