import {
  contactInboxRepository,
  contactRepository,
  type DestinationContactInboxRow,
} from "@chatbotx.io/database/repositories"
import type { HashedCapiUserData } from "@chatbotx.io/utils/meta-capi"
import { parseContactIdentifier } from "../contact/utils"
import { ChatbotXException } from "../errors"
import {
  type ContactAccessGuard,
  refusesEmailOrPhoneMatch,
} from "./accessible-contact"
import { capiEventRequiresCtwaClid } from "./channel-policy"
import type { MetaDestination } from "./destination"
import {
  type MetaConversionsErrorBody,
  metaConversionsErrorBody,
} from "./errors"
import { hashCustomerIdentifiers, mergeHashedUserData } from "./hash-user-data"
import { validCapiPhoneE164 } from "./identifier-validity"

const PREHASHED_PATTERN = /^[a-f0-9]{64}$/i

/** What the caller said about the customer; at least one field is set. */
export type CustomerInput = {
  email?: string
  phone?: string
  /** `id:…`, `phone:…` or `email:…`, the identifier the rest of the public API uses. */
  contact?: string
}

/**
 * How the customer reaches Meta. `chat`: a conversation on this destination, so
 * the event carries the messaging identity (the best match). `inStore`: hashed
 * email / phone only.
 */
export type ResolvedCustomer =
  | {
      matchedAs: "chat"
      contactId: string
      contactInboxId: string
      messagingSourceId: string
      ctwaClid: string | null
      /** Hashes of an email / phone the caller also sent; null when it sent none. */
      userData: HashedCapiUserData | null
      /**
       * The identity an in-store sale of this customer would carry (what was
       * sent merged with the contact's own); null when there is none. What the
       * event falls back to when it cannot go as a chat event.
       */
      inStoreUserData: HashedCapiUserData | null
    }
  | {
      matchedAs: "inStore"
      contactId: string | null
      userData: HashedCapiUserData
    }

type CustomerFailure = { ok: false; error: MetaConversionsErrorBody }

type CustomerResult = { ok: true; customer: ResolvedCustomer } | CustomerFailure

/**
 * A resolved customer with the hashes of the email / phone the caller sent (null
 * when it sent none), so the request hash reuses them: it never includes the
 * contact's own identity.
 */
export type CustomerResolution =
  | {
      ok: true
      customer: ResolvedCustomer
      callerUserData: HashedIdentifiers | null
    }
  | CustomerFailure

const rejected = (
  key: Parameters<typeof metaConversionsErrorBody>[0],
): CustomerFailure => ({ ok: false, error: metaConversionsErrorBody(key) })

type HashedIdentifiers = Pick<HashedCapiUserData, "em" | "ph">

type IdentifiersResult =
  | {
      ok: true
      hashed: HashedIdentifiers
      /** The values the hashes were made from, as a contact stores them; null when not given. */
      normalized: { email: string | null; phone: string | null }
    }
  | { ok: false; error: MetaConversionsErrorBody }

/** Plain email / phone, normalized and hashed; a pre-hashed or malformed value is refused. */
export async function hashPlainIdentifiers(
  input: { email?: string; phone?: string },
  targetCountry: string | null,
): Promise<IdentifiersResult> {
  const { email, phone } = input
  if (
    (email && PREHASHED_PATTERN.test(email.trim())) ||
    (phone && PREHASHED_PATTERN.test(phone.trim()))
  ) {
    return {
      ok: false,
      error: metaConversionsErrorBody("customerAlreadyHashed"),
    }
  }
  const e164 = phone ? validCapiPhoneE164(phone, targetCountry) : null
  const hashed = await hashCustomerIdentifiers({ email, phone: e164 })
  if (email && !hashed.em) {
    return { ok: false, error: metaConversionsErrorBody("emailInvalid") }
  }
  if (phone && !e164) {
    return { ok: false, error: metaConversionsErrorBody("phoneInvalid") }
  }
  return {
    ok: true,
    hashed,
    normalized: {
      email: email ? email.trim().toLowerCase() : null,
      phone: e164 || null,
    },
  }
}

const hasIdentity = (userData: HashedIdentifiers): boolean =>
  Boolean(userData.em?.length || userData.ph?.length)

type ContactRow = {
  id: string
  email: string | null
  phoneNumber: string | null
}

type IdentifierWhere = ReturnType<typeof parseContactIdentifier>["where"]

/**
 * The `where` of an identifier, or null when it is malformed or the caller may
 * not match by it (the contact then cannot be answered).
 */
function parseIdentifier(
  identifier: string,
  canMatchByEmailOrPhone: boolean | undefined,
): IdentifierWhere | null {
  if (refusesEmailOrPhoneMatch(identifier, canMatchByEmailOrPhone)) {
    return null
  }
  try {
    return parseContactIdentifier(identifier).where
  } catch (error) {
    if (error instanceof ChatbotXException && error.code === "notFound") {
      return null
    }
    throw error
  }
}

const matchesIdentifier = (row: ContactRow, where: IdentifierWhere): boolean =>
  (where.id !== undefined && row.id === where.id) ||
  (where.email !== undefined && row.email === where.email) ||
  (where.phoneNumber !== undefined && row.phoneNumber === where.phoneNumber)

/**
 * The contacts the identifiers of a batch name, resolved with ONE query
 * (workspace-scoped), then filtered by the member's access guard once per
 * distinct contact. Maps each identifier to its contact, or null.
 */
async function resolveContacts(input: {
  workspaceId: string
  identifiers: string[]
  assertContactAccess?: ContactAccessGuard
  canMatchByEmailOrPhone?: boolean
}): Promise<Map<string, ContactRow | null>> {
  const parsed = new Map(
    input.identifiers.map((identifier) => [
      identifier,
      parseIdentifier(identifier, input.canMatchByEmailOrPhone),
    ]),
  )
  const wheres = [...parsed.values()].filter((where) => where !== null)
  const rows = await contactRepository.listByIdentities({
    workspaceId: input.workspaceId,
    ids: wheres.flatMap((where) => (where.id ? [where.id] : [])),
    emails: wheres.flatMap((where) => (where.email ? [where.email] : [])),
    phoneNumbers: wheres.flatMap((where) =>
      where.phoneNumber ? [where.phoneNumber] : [],
    ),
  })

  const allowed = new Map<string, boolean>()
  const mayUse = async (row: ContactRow): Promise<boolean> => {
    const known = allowed.get(row.id)
    if (known !== undefined) {
      return known
    }
    let ok = true
    try {
      await input.assertContactAccess?.(row.id)
    } catch (error) {
      // Only "not found" (a contact the caller may not see) is an answer.
      if (!(error instanceof ChatbotXException && error.code === "notFound")) {
        throw error
      }
      ok = false
    }
    allowed.set(row.id, ok)
    return ok
  }

  const resolved = new Map<string, ContactRow | null>()
  for (const [identifier, where] of parsed) {
    const row = where
      ? rows.find((candidate) => matchesIdentifier(candidate, where))
      : undefined
    resolved.set(identifier, row && (await mayUse(row)) ? row : null)
  }
  return resolved
}

type ChatRef = Pick<
  DestinationContactInboxRow,
  "id" | "contactId" | "sourceId" | "referral"
>

/**
 * How one customer reaches Meta, the rule the offline route and the file import
 * share: a chat on the destination is a chat customer (the best match); any
 * other is an in-store sale identified by hashed email / phone, the ones given
 * merged with the matched contact's own. `chat` is the customer's usable chat
 * (a WhatsApp chat without a click-to-WhatsApp click is not usable).
 */
export async function classifyCustomer(input: {
  hashed: HashedIdentifiers
  chat?: ChatRef
  contact?: ContactRow
}): Promise<CustomerResult> {
  const { hashed, chat, contact } = input
  const own = contact
    ? await hashCustomerIdentifiers({
        email: contact.email,
        phone: contact.phoneNumber,
      })
    : {}
  const inStore = mergeHashedUserData(hashed, own)
  const inStoreUserData = hasIdentity(inStore) ? inStore : null
  if (chat) {
    return {
      ok: true,
      customer: {
        matchedAs: "chat",
        contactId: chat.contactId,
        contactInboxId: chat.id,
        messagingSourceId: chat.sourceId ?? "",
        ctwaClid: chat.referral?.ctwaClid ?? null,
        userData: hasIdentity(hashed) ? hashed : null,
        inStoreUserData,
      },
    }
  }
  return inStoreUserData
    ? {
        ok: true,
        customer: {
          matchedAs: "inStore",
          contactId: contact?.id ?? null,
          userData: inStoreUserData,
        },
      }
    : rejected("customerNotIdentifiable")
}

/**
 * Resolves who the customer is for every event of a batch, in order, with a
 * constant number of queries: one for the contacts, one for their chats on the
 * destination. A `contact` with a chat conversation on this destination is a
 * chat customer; a WhatsApp conversation without a click-to-WhatsApp click
 * cannot carry a messaging event, so that contact is sent in-store by its own
 * email / phone instead.
 */
export async function resolveCustomers(input: {
  workspaceId: string
  targetCountry: string | null
  destination: MetaDestination
  customers: CustomerInput[]
  assertContactAccess?: ContactAccessGuard
  canMatchByEmailOrPhone?: boolean
}): Promise<CustomerResolution[]> {
  const { destination } = input
  const plain = await Promise.all(
    input.customers.map((customer) =>
      hashPlainIdentifiers(customer, input.targetCountry),
    ),
  )
  const contacts = await resolveContacts({
    workspaceId: input.workspaceId,
    identifiers: [
      ...new Set(
        input.customers.flatMap((customer, index) =>
          customer.contact && plain[index]?.ok ? [customer.contact] : [],
        ),
      ),
    ],
    assertContactAccess: input.assertContactAccess,
    canMatchByEmailOrPhone: input.canMatchByEmailOrPhone,
  })
  const contactIds = [
    ...new Set(
      [...contacts.values()].flatMap((contact) =>
        contact ? [contact.id] : [],
      ),
    ),
  ]
  const chats = new Map(
    (
      await contactInboxRepository.listNewestForDestinationByContacts({
        workspaceId: input.workspaceId,
        inboxId: destination.inboxId,
        contactIds,
        requireCtwaClid: capiEventRequiresCtwaClid(
          destination.channel,
          "business_messaging",
        ),
      })
    ).map((chat) => [chat.contactId, chat]),
  )

  return await Promise.all(
    input.customers.map(
      async (customer, index): Promise<CustomerResolution> => {
        const identifiers = plain[index]
        if (!identifiers?.ok) {
          return identifiers ?? rejected("customerRequired")
        }
        const callerUserData = hasIdentity(identifiers.hashed)
          ? identifiers.hashed
          : null
        if (!customer.contact) {
          return callerUserData
            ? {
                ok: true,
                callerUserData,
                customer: {
                  matchedAs: "inStore",
                  contactId: null,
                  userData: callerUserData,
                },
              }
            : rejected("customerRequired")
        }
        const contact = contacts.get(customer.contact)
        if (!contact) {
          return rejected("contactNotFound")
        }
        const classified = await classifyCustomer({
          hashed: identifiers.hashed,
          chat: chats.get(contact.id),
          contact,
        })
        return classified.ok ? { ...classified, callerUserData } : classified
      },
    ),
  )
}
