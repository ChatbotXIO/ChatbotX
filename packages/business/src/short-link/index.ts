import {
  contactInboxRepository,
  type ShortLinkKind,
  type ShortLinkTarget,
  shortLinkRepository,
} from "@chatbotx.io/database/repositories"
import { isBigintId } from "@chatbotx.io/database/utils"
import {
  APPOINTMENT_INBOX_LINK_TTL_MS,
  signAppointmentWebviewToken,
} from "@chatbotx.io/encryption/appointment-webview-token"
import { signLeaderboardViewToken } from "@chatbotx.io/encryption/leaderboard-view-token"
import { signMiniAppToken } from "@chatbotx.io/encryption/mini-app-token"
import { signMinigamePlayToken } from "@chatbotx.io/encryption/minigame-play-token"
import {
  SHOP_TOKEN_TTL_MS,
  signShopToken,
} from "@chatbotx.io/encryption/shop-token"

export type {
  ShortLinkKind,
  ShortLinkTarget,
} from "@chatbotx.io/database/repositories"

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * One entry per tool: the variable a flow fills, the short path it is served
 * at, and how long a sent link keeps its identity (the lifetime the tool's own
 * signed token has; each send restarts it).
 */
export const SHORT_LINK_KINDS = {
  leaderboard: {
    variablePrefix: "leaderboard_code:",
    path: "lb",
    ttlMs: 30 * DAY_MS,
  },
  minigame: { variablePrefix: "minigame_code:", path: "mg", ttlMs: DAY_MS },
  miniApp: { variablePrefix: "mini_app_code:", path: "ma", ttlMs: 7 * DAY_MS },
  appointment: {
    variablePrefix: "appointment_code:",
    path: "ap",
    ttlMs: APPOINTMENT_INBOX_LINK_TTL_MS,
  },
  // `shop_code:<workspaceId>`: a shop is the workspace's own, so the id only
  // lets an unfilled link open the right shop; a send always uses its own
  // workspace (a flow copied by a template still names the source one).
  shop: { variablePrefix: "shop_code:", path: "sp", ttlMs: SHOP_TOKEN_TTL_MS },
} as const satisfies Record<
  ShortLinkKind,
  { variablePrefix: string; path: string; ttlMs: number }
>

const KIND_ENTRIES = Object.entries(SHORT_LINK_KINDS) as [
  ShortLinkKind,
  (typeof SHORT_LINK_KINDS)[ShortLinkKind],
][]

/** `{{<prefix><id>}}`, the variable a short link to `target` is sent with. */
export const formatShortLinkVariable = (target: ShortLinkTarget): string =>
  `{{${SHORT_LINK_KINDS[target.kind].variablePrefix}${target.id}}}`

export const isShortLinkVariable = (variable: string): boolean => {
  const trimmed = variable.trim()
  return KIND_ENTRIES.some(([, config]) =>
    trimmed.startsWith(config.variablePrefix),
  )
}

/**
 * The tool a `leaderboard_code:<id>` / `minigame_code:<id>` /
 * `mini_app_code:<id>` / `appointment_code:<id>` / `shop_code:<id>` token
 * names, or null.
 */
export const parseShortLinkVariable = (
  variable: string,
): ShortLinkTarget | null => {
  const trimmed = variable.trim()
  for (const [kind, config] of KIND_ENTRIES) {
    if (trimmed.startsWith(config.variablePrefix)) {
      const id = trimmed.slice(config.variablePrefix.length).trim()
      return isBigintId(id) ? { kind, id } : null
    }
  }
  return null
}

const CODE_LENGTH = 10
const CODE_ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
/** Largest multiple of the alphabet size below 256, so every symbol is equally likely. */
const UNBIASED_BYTE_LIMIT = 256 - (256 % CODE_ALPHABET.length)
const MAX_ISSUE_ATTEMPTS = 3
const DIGITS_ONLY_PATTERN = /^\d+$/
const CODE_PATTERN = /^[0-9A-Za-z]+$/

/**
 * A random base62 code. The short route reads an all-digit path as a tool id,
 * so a code made only of digits is redrawn.
 */
const generateCode = (): string => {
  let code = ""
  while (code.length < CODE_LENGTH) {
    const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH * 2))
    for (const byte of bytes) {
      if (byte < UNBIASED_BYTE_LIMIT && code.length < CODE_LENGTH) {
        code += CODE_ALPHABET[byte % CODE_ALPHABET.length]
      }
    }
  }
  return DIGITS_ONLY_PATTERN.test(code) ? generateCode() : code
}

/** A code the short route can look up (base62, fixed length). */
export const isShortLinkCode = (value: string): boolean =>
  value.length === CODE_LENGTH && CODE_PATTERN.test(value)

/**
 * The code of one contact's short link to a tool, creating it on first use
 * and pushing its expiry forward on every later one.
 */
export async function issueShortLinkCode(input: {
  target: ShortLinkTarget
  workspaceId: string
  contactId: string
  contactInboxId: string | null
}): Promise<string> {
  const expiresAt = new Date(
    Date.now() + SHORT_LINK_KINDS[input.target.kind].ttlMs,
  )
  for (let attempt = 0; attempt < MAX_ISSUE_ATTEMPTS; attempt++) {
    const code = await shortLinkRepository.upsert({
      target: input.target,
      workspaceId: input.workspaceId,
      contactId: input.contactId,
      contactInboxId: input.contactInboxId,
      code: generateCode(),
      expiresAt,
    })
    if (code) {
      return code
    }
  }
  throw new Error("Could not issue a unique short link code")
}

/**
 * Leaderboard, minigame and appointment tokens name a channel identity; Mini
 * App and shop tokens only the contact (a shop link keeps the channel when
 * there is one, for the order messages).
 */
const needsContactInbox = (kind: ShortLinkKind): boolean =>
  kind !== "miniApp" && kind !== "shop"

/**
 * Value of a short-link variable: the contact's personal code, or the tool id
 * itself when there is no channel identity to attach (the link then opens the
 * tool anonymously, as an unfilled token did). "" when the id does not name a
 * tool of this workspace.
 */
export async function resolveShortLinkVariable(input: {
  variable: string
  workspaceId: string
  contactId: string
  contactInboxId: string | null
}): Promise<string> {
  const parsed = parseShortLinkVariable(input.variable)
  if (!parsed) {
    return ""
  }
  const target: ShortLinkTarget =
    parsed.kind === "shop" ? { kind: "shop", id: input.workspaceId } : parsed
  const exists = await shortLinkRepository.targetExists({
    target,
    workspaceId: input.workspaceId,
  })
  if (!exists) {
    return ""
  }
  if (needsContactInbox(target.kind) && !input.contactInboxId) {
    return target.id
  }
  return await issueShortLinkCode({
    target,
    workspaceId: input.workspaceId,
    contactId: input.contactId,
    contactInboxId: input.contactInboxId,
  })
}

const targetOf = (link: {
  leaderboardId: string | null
  minigameId: string | null
  miniAppId: string | null
  appointmentCalendarId: string | null
  shopWorkspaceId: string | null
}): ShortLinkTarget | null => {
  if (link.leaderboardId) {
    return { kind: "leaderboard", id: link.leaderboardId }
  }
  if (link.minigameId) {
    return { kind: "minigame", id: link.minigameId }
  }
  if (link.miniAppId) {
    return { kind: "miniApp", id: link.miniAppId }
  }
  if (link.appointmentCalendarId) {
    return { kind: "appointment", id: link.appointmentCalendarId }
  }
  if (link.shopWorkspaceId) {
    return { kind: "shop", id: link.shopWorkspaceId }
  }
  return null
}

/** The contact a live link stands for, or null when its channel is gone. */
const resolveIdentity = async (link: {
  workspaceId: string
  contactId: string
  contactInboxId: string | null
}): Promise<{ contactId: string; contactInboxId: string | null } | null> => {
  if (!link.contactInboxId) {
    return { contactId: link.contactId, contactInboxId: null }
  }
  const contactInbox = await contactInboxRepository.findFullByIdForWorkspace({
    id: link.contactInboxId,
    workspaceId: link.workspaceId,
  })
  return contactInbox
    ? { contactId: contactInbox.contactId, contactInboxId: contactInbox.id }
    : null
}

/**
 * A booking token for the contact, as an inbox booking link signs it. Null
 * when the calendar no longer takes bookings or the contact has no direct
 * conversation for the confirmation to go to.
 */
const signAppointmentTokenFor = async (input: {
  calendarId: string
  workspaceId: string
  contactId: string
  contactInboxId: string
}): Promise<string | null> => {
  const [bookable, conversationId] = await Promise.all([
    shortLinkRepository.isCalendarBookable({
      workspaceId: input.workspaceId,
      calendarId: input.calendarId,
    }),
    shortLinkRepository.findDmConversationId({
      workspaceId: input.workspaceId,
      contactId: input.contactId,
    }),
  ])
  if (!(bookable && conversationId)) {
    return null
  }
  return await signAppointmentWebviewToken(
    {
      source: "inbox",
      mode: "book",
      workspaceId: input.workspaceId,
      calendarId: input.calendarId,
      contactId: input.contactId,
      conversationId,
      contactInboxId: input.contactInboxId,
    },
    APPOINTMENT_INBOX_LINK_TTL_MS,
  )
}

const APPOINTMENT_TOKEN_PREFIX = "appointment_token:"

/**
 * `{{appointment_token:<calendarId>}}`: the booking token itself, for a full
 * booking link (`/booking/picker?token=…`) where the token must end the URL.
 */
export const isAppointmentTokenVariable = (variable: string): boolean =>
  variable.trim().startsWith(APPOINTMENT_TOKEN_PREFIX)

/**
 * Value of `{{appointment_token:<calendarId>}}`: a booking token for the
 * contact, signed at send time as an inbox booking link is (valid 24 hours).
 * "" when the id names no bookable calendar of this workspace, or the contact
 * has no channel or direct conversation for the confirmation to go to.
 */
export async function resolveAppointmentTokenVariable(input: {
  variable: string
  workspaceId: string
  contactId: string
  contactInboxId: string | null
}): Promise<string> {
  const calendarId = input.variable
    .trim()
    .slice(APPOINTMENT_TOKEN_PREFIX.length)
    .trim()
  if (!(isBigintId(calendarId) && input.contactInboxId)) {
    return ""
  }
  return (
    (await signAppointmentTokenFor({
      calendarId,
      workspaceId: input.workspaceId,
      contactId: input.contactId,
      contactInboxId: input.contactInboxId,
    })) ?? ""
  )
}

/** The tool's own signed token for the contact, or null when it needs a channel the link lacks. */
const signTokenFor = async (input: {
  target: ShortLinkTarget
  workspaceId: string
  contactId: string
  contactInboxId: string | null
}): Promise<string | null> => {
  const { target, workspaceId, contactId, contactInboxId } = input
  const kind = target.kind
  switch (kind) {
    case "leaderboard":
      return contactInboxId
        ? await signLeaderboardViewToken({
            workspaceId,
            contactId,
            contactInboxId,
          })
        : null
    case "minigame":
      return contactInboxId
        ? await signMinigamePlayToken({
            workspaceId,
            contactId,
            contactInboxId,
          })
        : null
    case "miniApp":
      return await signMiniAppToken({ workspaceId, contactId })
    case "appointment":
      return contactInboxId
        ? await signAppointmentTokenFor({
            calendarId: target.id,
            workspaceId,
            contactId,
            contactInboxId,
          })
        : null
    // The conversation is resolved when the order is placed, as for
    // `{{shop_token}}`.
    case "shop":
      return await signShopToken({
        workspaceId,
        contactId,
        contactInboxId,
        conversationId: null,
      })
    default: {
      const exhaustive: never = kind
      throw new Error(`Unhandled short link kind: ${String(exhaustive)}`)
    }
  }
}

/**
 * What a short link opens: the tool, plus a freshly signed token for the
 * contact (read from the contact inbox now, so a link sent before a contact
 * merge follows the surviving contact). An expired code, or one whose channel
 * is gone, still opens the tool with `token: null`, as an expired token did.
 * Null for an unknown code or one of another kind.
 */
export async function resolveShortLinkCode(input: {
  kind: ShortLinkKind
  code: string
}): Promise<{
  target: ShortLinkTarget
  workspaceId: string
  token: string | null
} | null> {
  if (!isShortLinkCode(input.code)) {
    return null
  }
  const link = await shortLinkRepository.findByCode(input.code)
  const target = link ? targetOf(link) : null
  if (!(link && target) || target.kind !== input.kind) {
    return null
  }
  const { workspaceId } = link
  if (link.expiresAt.getTime() < Date.now()) {
    return { target, workspaceId, token: null }
  }
  const identity = await resolveIdentity(link)
  if (!identity) {
    return { target, workspaceId, token: null }
  }
  return {
    target,
    workspaceId,
    token: await signTokenFor({ target, workspaceId, ...identity }),
  }
}
