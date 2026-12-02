import {
  contactInboxRepository,
  leaderboardRepository,
  leaderboardViewLinkRepository,
} from "@chatbotx.io/database/repositories"
import type { LeaderboardModel } from "@chatbotx.io/database/types"
import { isBigintId } from "@chatbotx.io/database/utils"
import { signLeaderboardViewToken } from "@chatbotx.io/encryption/leaderboard-view-token"

/**
 * `{{leaderboard_code:<leaderboardId>}}` — filled per contact with the code of
 * their short personal link, so a message carries `<origin>/lb/<code>`
 * instead of the long signed view token.
 */
export const LEADERBOARD_CODE_VARIABLE_PREFIX = "leaderboard_code:"

export const formatLeaderboardCodeVariable = (leaderboardId: string): string =>
  `{{${LEADERBOARD_CODE_VARIABLE_PREFIX}${leaderboardId}}}`

export const isLeaderboardCodeVariable = (variable: string): boolean =>
  variable.trim().startsWith(LEADERBOARD_CODE_VARIABLE_PREFIX)

/** The leaderboard id a `leaderboard_code:<id>` token names, or null. */
export const parseLeaderboardCodeVariable = (
  variable: string,
): string | null => {
  const trimmed = variable.trim()
  if (!trimmed.startsWith(LEADERBOARD_CODE_VARIABLE_PREFIX)) {
    return null
  }
  const id = trimmed.slice(LEADERBOARD_CODE_VARIABLE_PREFIX.length).trim()
  return isBigintId(id) ? id : null
}

const CODE_LENGTH = 10
const CODE_ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
/** Largest multiple of the alphabet size below 256, so every symbol is equally likely. */
const UNBIASED_BYTE_LIMIT = 256 - (256 % CODE_ALPHABET.length)
const MAX_ISSUE_ATTEMPTS = 3
const DIGITS_ONLY_PATTERN = /^\d+$/
const VIEW_CODE_PATTERN = /^[0-9A-Za-z]+$/
/** Same lifetime the signed view token has: campaigns run for weeks. */
const LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000

/**
 * A random base62 code. Always contains a letter in practice, and the route
 * treats an all-digit path as a leaderboard id, so one made only of digits is
 * redrawn.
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

/** A code the `/lb/<code>` route can look up (base62, fixed length). */
export const isLeaderboardViewCode = (value: string): boolean =>
  value.length === CODE_LENGTH && VIEW_CODE_PATTERN.test(value)

/**
 * The code of one contact inbox's short link to a leaderboard, creating it on
 * first use and pushing its expiry forward on every later one.
 */
export async function issueLeaderboardViewCode(input: {
  leaderboard: Pick<LeaderboardModel, "id" | "workspaceId">
  contactId: string
  contactInboxId: string
}): Promise<string> {
  const expiresAt = new Date(Date.now() + LINK_TTL_MS)
  for (let attempt = 0; attempt < MAX_ISSUE_ATTEMPTS; attempt++) {
    const code = await leaderboardViewLinkRepository.upsert({
      leaderboardId: input.leaderboard.id,
      workspaceId: input.leaderboard.workspaceId,
      contactId: input.contactId,
      contactInboxId: input.contactInboxId,
      code: generateCode(),
      expiresAt,
    })
    if (code) {
      return code
    }
  }
  throw new Error("Could not issue a unique leaderboard view code")
}

/**
 * Value of `{{leaderboard_code:<id>}}`: the contact's personal code, or the
 * leaderboard id itself when there is no channel identity to attach (the
 * link then opens the board without a personal bar). "" when the id does not
 * name a leaderboard of this workspace.
 */
export async function resolveLeaderboardCodeVariable(input: {
  variable: string
  workspaceId: string
  contactId: string
  contactInboxId: string | null
}): Promise<string> {
  const leaderboardId = parseLeaderboardCodeVariable(input.variable)
  if (!leaderboardId) {
    return ""
  }
  const leaderboard = await leaderboardRepository.findByIdAndWorkspace({
    id: leaderboardId,
    workspaceId: input.workspaceId,
  })
  if (!leaderboard) {
    return ""
  }
  if (!input.contactInboxId) {
    return leaderboard.id
  }
  return await issueLeaderboardViewCode({
    leaderboard,
    contactId: input.contactId,
    contactInboxId: input.contactInboxId,
  })
}

/**
 * What `/lb/<code>` opens: the leaderboard, plus a freshly signed view token
 * for the page's personal bar. The contact is read from the contact inbox
 * now, so a link sent before a contact merge follows the surviving contact.
 * An expired code (or one whose channel is gone) still opens the board, with
 * `viewToken: null` — like an expired signed token did. Null for an unknown
 * code.
 */
export async function resolveLeaderboardViewCode(
  code: string,
): Promise<{ leaderboardId: string; viewToken: string | null } | null> {
  if (!isLeaderboardViewCode(code)) {
    return null
  }
  const link = await leaderboardViewLinkRepository.findByCode(code)
  if (!link) {
    return null
  }
  if (link.expiresAt.getTime() < Date.now()) {
    return { leaderboardId: link.leaderboardId, viewToken: null }
  }
  const contactInbox = await contactInboxRepository.findFullByIdForWorkspace({
    id: link.contactInboxId,
    workspaceId: link.workspaceId,
  })
  if (!contactInbox) {
    return { leaderboardId: link.leaderboardId, viewToken: null }
  }
  return {
    leaderboardId: link.leaderboardId,
    viewToken: await signLeaderboardViewToken({
      workspaceId: link.workspaceId,
      contactId: contactInbox.contactId,
      contactInboxId: contactInbox.id,
    }),
  }
}
