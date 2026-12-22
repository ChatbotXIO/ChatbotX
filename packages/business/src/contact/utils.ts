import type { ContactModel } from "@chatbotx.io/database/types"
import { encryptedDataSchema, encryptUtils } from "@chatbotx.io/encryption"
import { CONTACT_INFO_IDENTITY_CHANNELS } from "@chatbotx.io/utils/contact-identifier"
import { z } from "zod"
import { notFoundException } from "../errors"

/** Digits only, and no longer than a bigint id can be: a longer number would overflow the column and fail in SQL as a 500. */
const NUMERIC_IDENTIFIER = /^\d{1,18}$/

export function parseContactIdentifier(identifier: string) {
  const colonIndex = identifier.indexOf(":")
  const prefix = identifier.slice(0, colonIndex)
  const value = identifier.slice(colonIndex + 1)
  if (colonIndex === -1 || !value) {
    throw notFoundException("Invalid identifier format")
  }
  const where: { id?: string; email?: string; phoneNumber?: string } = {}
  if (prefix === "id") {
    if (!NUMERIC_IDENTIFIER.test(value)) {
      throw notFoundException("Contact not found")
    }
    where.id = value
  } else if (prefix === "email") {
    where.email = value
  } else if (prefix === "phone") {
    where.phoneNumber = value
  } else {
    throw notFoundException(
      "Invalid identifier format. Use id:, email:, or phone: prefix",
    )
  }
  return { prefix, value, where }
}

const TOKEN_TTL_MS = 365 * 24 * 60 * 60 * 1000 // 1 year

const encryptedPayloadSchema = z.object({
  cid: z.string(),
  wid: z.string(),
  exp: z.number(),
})

const payloadSchema = encryptedPayloadSchema.omit({ exp: true })
type UnsubscribePayload = z.infer<typeof payloadSchema>

export async function buildUnsubscribeUrl(
  appUrl: string,
  contactId: string,
  workspaceId: string,
): Promise<string> {
  return `${appUrl}/unsubscribe?token=${await generateUnsubscribeToken(contactId, workspaceId)}`
}

async function generateUnsubscribeToken(
  contactId: string,
  workspaceId: string,
): Promise<string> {
  const encrypted = await encryptUtils.encryptObject({
    cid: contactId,
    wid: workspaceId,
    exp: Date.now() + TOKEN_TTL_MS,
  })
  return Buffer.from(JSON.stringify(encrypted)).toString("base64url")
}

export async function verifyUnsubscribeToken(
  token: string,
): Promise<UnsubscribePayload> {
  const json = Buffer.from(token, "base64url").toString("utf8")
  const encrypted = encryptedDataSchema.parse(JSON.parse(json))
  const { exp, ...payload } = await encryptUtils.decryptObject(
    encrypted,
    encryptedPayloadSchema,
  )
  if (exp < Date.now()) {
    throw new Error("Unsubscribe token has expired")
  }
  return payload
}

const CONTACT_INFO_IDENTITY_CHANNEL_SET: ReadonlySet<string> = new Set(
  CONTACT_INFO_IDENTITY_CHANNELS,
)

/**
 * Hides the channel identifier (`ContactInbox.sourceId`) of an identity that IS
 * a phone number or an email address (WhatsApp, voice, smtp), for a caller who
 * may not see email and phone. The column is never null, so the identifier
 * becomes the empty string: every reader already treats a falsy id as "nothing
 * to show". Other channels' ids (a Messenger PSID, a Telegram id) are not
 * contact info and stay.
 */
export function maskContactInboxIdentifier<
  TContactInbox extends { channel: string; sourceId: string },
>(contactInbox: TContactInbox): TContactInbox {
  return CONTACT_INFO_IDENTITY_CHANNEL_SET.has(contactInbox.channel)
    ? { ...contactInbox, sourceId: "" }
    : contactInbox
}

const isMaskableContactInbox = (
  value: unknown,
): value is { channel: string; sourceId: string } =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { channel?: unknown }).channel === "string" &&
  typeof (value as { sourceId?: unknown }).sourceId === "string"

/**
 * `maskContactInboxIdentifier` for every `contactInboxes` entry of a row that
 * has none of the email/phone columns to hide (an export row, where they are
 * already stripped).
 */
export function maskContactInboxIdentifiers<
  TRow extends {
    contactInboxes?: readonly { channel: string; sourceId: string }[] | null
  },
>(row: TRow): TRow {
  return {
    ...row,
    contactInboxes: row.contactInboxes?.map(maskContactInboxIdentifier),
  }
}

/**
 * Email and phone become null; the identifiers of any `contactInboxes` the
 * contact carries (see `maskContactInboxIdentifier`) are hidden with them, so
 * one call covers everything a contact object can reveal.
 */
export function maskContactEmailAndPhone<
  TContact extends { email: string | null; phoneNumber: string | null },
>(contact: TContact): TContact {
  const masked: TContact = { ...contact, email: null, phoneNumber: null }
  const { contactInboxes } = contact as { contactInboxes?: unknown }
  if (!Array.isArray(contactInboxes)) {
    return masked
  }
  return {
    ...masked,
    contactInboxes: contactInboxes.map((contactInbox: unknown) =>
      isMaskableContactInbox(contactInbox)
        ? maskContactInboxIdentifier(contactInbox)
        : contactInbox,
    ),
  }
}

/**
 * The full-name write for a contact that already exists, shared by the field
 * update and the upsert (`{}` means no write). A full name sent with a changed
 * first or last name is written with them even when it equals the stored one:
 * naming it is what keeps it, otherwise the changed part would drop it. The
 * stored name sent again rides along with any other write for the same reason
 * (a part changed by a concurrent writer would clear a name this write did not
 * name), and on its own it is no change. A client echoing back the computed
 * first + last (or the channel's name) must not freeze it as if a member had
 * typed it, and clearing a full name that is not stored changes nothing.
 */
export const resolveFullNameWrite = (props: {
  /** As the caller sent it; `""` clears. */
  submittedFullName: string
  existing: Pick<ContactModel, "displayName" | "fullName">
  hasChangedPart: boolean
  /** Whether the same UPDATE writes other columns anyway. */
  hasOtherWrite: boolean
}): Partial<Pick<ContactModel, "displayName">> => {
  const { submittedFullName, existing, hasChangedPart, hasOtherWrite } = props
  const displayName = submittedFullName.trim() || null
  if (hasChangedPart) {
    return { displayName }
  }
  if (displayName === existing.displayName) {
    return displayName !== null && hasOtherWrite ? { displayName } : {}
  }
  return displayName === (existing.fullName?.trim() || null)
    ? {}
    : { displayName }
}
