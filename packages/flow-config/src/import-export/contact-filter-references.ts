import {
  type ContactIdentifierFilterField,
  contactIdentifierFilterFields,
} from "@chatbotx.io/utils/contact-identifier"
import { EXTERNAL_REFERENCE_KIND } from "./external-reference-kind"

/**
 * The entity a Condition row's `value` holds for each contact-filter `field`
 * whose value is an id rather than free text. A field absent from this map has
 * a plain value (a country, a date, a number) and is never rewritten.
 *
 * Lives here, not in `packages/database`, because `database` depends on
 * `flow-config`: `packages/database` pins this map against the real
 * `ContactFilterField` enum (`satisfies Partial<Record<ContactFilterField,
 * …>>`) and a test fails when an id-valued field is left out.
 *
 * The value is a string, a string array, or both (`eq`/`in`/`ne`/`notIn`), so
 * one rule covers every operator; `isEmpty` carries no value at all.
 */
export type ContactFilterFieldReference = {
  readonly kind: string
}

// Channel ids (WhatsApp ID, BSUID, PSID, ...) are third-party ids this product
// never owns; a numeric PSID must not be mistaken for one of our ids.
const CHANNEL_IDENTIFIER_REFERENCES = Object.fromEntries(
  contactIdentifierFilterFields.options.map((field) => [
    field,
    { kind: EXTERNAL_REFERENCE_KIND },
  ]),
) as Record<
  ContactIdentifierFilterField,
  { readonly kind: typeof EXTERNAL_REFERENCE_KIND }
>

export const CONTACT_FILTER_FIELD_REFERENCE = {
  ...CHANNEL_IDENTIFIER_REFERENCES,
  // `contactId` is deliberately absent. `Contact.id` is a global primary key
  // and every filter query is scoped by the workspace, so in another workspace
  // an `eq`/`in` on it matches nobody and a `ne`/`notIn` matches everyone: kept
  // verbatim it never broadens the original meaning. Stripping it would leave a
  // `{ field, operator }` row with no value (invalid), and dropping a positive
  // condition would turn "only contact X" into "everyone".
  inbox: { kind: "inbox" },
  // The pages an order was created in: inbox ids, rewritten like `inbox`.
  channelOrderCreated: { kind: "inbox" },
  tags: { kind: "tag" },
  subscribedToDripCampaign: { kind: "sequence" },
  conversationAssigned: { kind: "workspaceMember" },
  entryPointsLinks: { kind: "reflink" },
  completedWhatsAppFlows: { kind: "whatsappFlow" },
  keywordsReceived: { kind: "automatedResponse" },
  executedFlow: { kind: "flow" },
  executedStep: { kind: "flowNode" },
  votedOnPoll: { kind: "poll" },
  // Broadcasts are one-off sends that never travel with a template.
  broadcastSent: { kind: "broadcast" },
  broadcastDelivered: { kind: "broadcast" },
  broadcastSeen: { kind: "broadcast" },
  broadcastClicked: { kind: "broadcast" },
  broadcastFailed: { kind: "broadcast" },
  // Product ids: `boughtItems` and `shoppingCartContainsItems` take a string
  // or array of `Product` ids (`queries/contact-filter/commerce.ts`).
  boughtItems: { kind: "product" },
  shoppingCartContainsItems: { kind: "product" },
  // Third-party ids this product never owns.
  commentedOnPost: { kind: EXTERNAL_REFERENCE_KIND },
  clickedAd: { kind: EXTERNAL_REFERENCE_KIND },
  originatedFromAd: { kind: EXTERNAL_REFERENCE_KIND },
  privateReplyReceived: { kind: EXTERNAL_REFERENCE_KIND },
  // Dictionary ids of a workspace's web pages and campaign parameters
  // (`ContactActivityTextReference`): no resource a template carries, so they
  // are kept verbatim like the ids above. An id from another workspace's
  // dictionary matches nobody here, as a foreign ad id does.
  visitedWebPage: { kind: EXTERNAL_REFERENCE_KIND },
  visitedWebParam: { kind: EXTERNAL_REFERENCE_KIND },
  originatedFromWebPage: { kind: EXTERNAL_REFERENCE_KIND },
  originatedFromWebParam: { kind: EXTERNAL_REFERENCE_KIND },
  emailSent: { kind: EXTERNAL_REFERENCE_KIND },
  emailDelivered: { kind: EXTERNAL_REFERENCE_KIND },
  emailOpened: { kind: EXTERNAL_REFERENCE_KIND },
  emailClicked: { kind: EXTERNAL_REFERENCE_KIND },
} as const satisfies Readonly<Record<string, ContactFilterFieldReference>>

const NUMERIC_ID = /^\d+$/

const collectNumericStrings = (node: unknown, into: Set<string>): void => {
  if (typeof node === "string") {
    if (NUMERIC_ID.test(node)) {
      into.add(node)
    }
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectNumericStrings(item, into)
    }
    return
  }
  if (node && typeof node === "object") {
    for (const child of Object.values(node)) {
      collectNumericStrings(child, into)
    }
  }
}

/**
 * Every id a stored contact filter `{ operator, conditions: [{ field, value }] }`
 * points at, with the kind of entity its `field` names. Shares
 * `CONTACT_FILTER_FIELD_REFERENCE` with the uninstall probe (which matches the
 * quoted ids inside the `value` of the same fields), so the write guard and
 * the probe cannot drift. Fields with a plain value are ignored; a malformed
 * filter yields nothing.
 */
export const contactFilterReferences = (
  filter: unknown,
): { kind: string; id: string }[] => {
  const conditions = (filter as { conditions?: unknown } | null)?.conditions
  if (!Array.isArray(conditions)) {
    return []
  }
  const found = new Map<string, { kind: string; id: string }>()
  for (const condition of conditions) {
    const { field, value } = (condition ?? {}) as {
      field?: unknown
      value?: unknown
    }
    const reference =
      typeof field === "string"
        ? (CONTACT_FILTER_FIELD_REFERENCE as Record<string, { kind: string }>)[
            field
          ]
        : undefined
    if (!reference) {
      continue
    }
    const ids = new Set<string>()
    collectNumericStrings(value, ids)
    for (const id of ids) {
      found.set(`${reference.kind}:${id}`, { kind: reference.kind, id })
    }
  }
  return [...found.values()]
}
