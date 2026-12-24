import type { ContentType, FileType } from "@chatbotx.io/database/partials"
import {
  getInboundOrder,
  getReferredProduct,
  getStoryReply,
  isMessageChannelOrderEntity,
  isMessageProductEntity,
} from "@chatbotx.io/sdk"
import { z } from "zod"

/**
 * The content of a message as an outbound webhook (and any other public
 * surface) shows it. Channel-agnostic: it reads only what the shared message
 * row stores, validates it against the known shapes and copies an allowlist of
 * fields per kind. Anything unknown is `unsupported`, never a raw copy: flow
 * tokens, button payloads, email HTML, card details and contact email/phone
 * never leave through here. Media links expire, so attachments carry no URL;
 * receivers fetch them with `messages.get`.
 */

/** `text` is cut to this many UTF-8 bytes. */
export const PUBLIC_MESSAGE_TEXT_MAX_BYTES = 16 * 1024
/**
 * The whole public content (all fields, attachments included) stays under this
 * many UTF-8 bytes of JSON, so the envelope around it keeps a webhook body
 * under the ~20 KB guide of Standard Webhooks. Over it, the content degrades
 * (shorter text, fewer list items) and is marked `truncated`; it never throws.
 */
export const PUBLIC_MESSAGE_CONTENT_MAX_BYTES = 18 * 1024
const MAX_FORM_ANSWERS = 100
const MAX_FORM_ANSWER_LENGTH = 1000
const MAX_LIST_ITEMS = 50
const MAX_ATTACHMENTS = 20
const MAX_NESTED_ITEMS = 10
/** Every other free-form string (names, titles, addresses, subjects, ids). */
const MAX_FIELD_LENGTH = 256
const MAX_LINK_LENGTH = 2048
const MAX_DEGRADE_ATTEMPTS = 8
const TEXT_CUT_SAFETY_BYTES = 64
const TRAILING_REPLACEMENT_CHARS = /\uFFFD+$/

const nullableString = z.string().nullable()

const attachmentSchema = z.object({
  id: z.string(),
  type: z.string(),
  mime_type: z.string(),
  name: nullableString,
  size: z.number(),
})

const formAnswerSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string()),
])

const orderItemSchema = z.object({
  retailer_id: z.string(),
  name: nullableString,
  quantity: z.number(),
  item_price: z.number(),
  currency: z.string(),
})

const productItemSchema = z.object({
  retailer_id: z.string(),
  product_id: nullableString,
  name: nullableString,
  price: z.number().nullable(),
  currency: nullableString,
})

const emailAddressesSchema = z.array(z.string())

/** The kind-specific fields; `attachments` is added to every kind. */
const publicMessageKindSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    text: nullableString,
    truncated: z.boolean(),
  }),
  z.object({
    kind: z.literal("media"),
    text: nullableString,
    truncated: z.boolean(),
  }),
  z.object({
    kind: z.literal("location"),
    latitude: z.number(),
    longitude: z.number(),
    name: nullableString,
    address: nullableString,
  }),
  z.object({ kind: z.literal("button_reply"), title: z.string() }),
  z.object({
    kind: z.literal("email"),
    subject: nullableString,
    from: nullableString,
    to: emailAddressesSchema,
    cc: emailAddressesSchema,
    text: nullableString,
    truncated: z.boolean(),
  }),
  z.object({
    kind: z.literal("contact_card"),
    contacts: z.array(
      z.object({
        name: nullableString,
        phones: z.array(z.string()),
        emails: z.array(z.string()),
      }),
    ),
    truncated: z.boolean(),
  }),
  z.object({
    kind: z.literal("template"),
    name: nullableString,
    language: nullableString,
  }),
  z.object({ kind: z.literal("story_reply"), story_id: z.string() }),
  z.object({ kind: z.literal("story_mention") }),
  z.object({ kind: z.literal("reel_share") }),
  z.object({
    kind: z.literal("shared_post"),
    post_id: z.string(),
    url: nullableString,
  }),
  z.object({
    kind: z.literal("order"),
    note: nullableString,
    title: nullableString,
    amount_text: nullableString,
    items: z.array(orderItemSchema),
    truncated: z.boolean(),
  }),
  z.object({
    kind: z.literal("product"),
    items: z.array(productItemSchema),
    truncated: z.boolean(),
  }),
  z.object({
    kind: z.literal("form_response"),
    name: nullableString,
    answers: z.record(z.string(), formAnswerSchema),
    truncated: z.boolean(),
  }),
  z.object({
    kind: z.literal("call"),
    direction: z.string(),
    status: z.string(),
    duration_seconds: z.number().nullable(),
  }),
  z.object({
    kind: z.literal("payment_method"),
    payment_method: z.string(),
  }),
  z.object({
    kind: z.literal("unsupported"),
    channel_content_type: nullableString,
  }),
])

export const publicMessageContentSchema = z.intersection(
  publicMessageKindSchema,
  z.object({ attachments: z.array(attachmentSchema) }),
)
export type PublicMessageContent = z.infer<typeof publicMessageContentSchema>

type PublicMessageKind = z.infer<typeof publicMessageKindSchema>
type PublicMessageKindName = PublicMessageKind["kind"]

/** Every kind the mapper can emit, for docs and the exhaustiveness test. */
export const PUBLIC_MESSAGE_KINDS = publicMessageKindSchema.options.map(
  (option) => option.shape.kind.value,
) satisfies PublicMessageKindName[]

/** What the mapper needs of a stored message (and its attachments). */
export type PublicMessageSource = {
  attachments: ReadonlyArray<{
    fileType: FileType
    id: string
    mimeType: string
    name: string | null
    size: number
  }>
  contentAttributes: unknown
  contentType: ContentType
  text: string | null
}

/** A tap on a visible button (D3): only its label; the raw payload carries internal ids and tokens and is never exposed. */
export type ButtonTap = { title: string }

const encoder = new TextEncoder()
const byteLength = (value: string): number => encoder.encode(value).length

/** The longest prefix of `text` that fits `maxBytes` of UTF-8, never ending inside a character. */
const cutToBytes = (text: string, maxBytes: number): string => {
  const bytes = encoder.encode(text)
  if (bytes.length <= maxBytes) {
    return text
  }
  // A cut inside a multi-byte character decodes to U+FFFD at the end: drop it.
  return new TextDecoder()
    .decode(bytes.slice(0, Math.max(0, maxBytes)))
    .replace(TRAILING_REPLACEMENT_CHARS, "")
}

const cap = (value: string, max: number = MAX_FIELD_LENGTH): string =>
  value.length > max ? value.slice(0, max) : value

const capOrNull = (value: string | null | undefined): string | null =>
  value ? cap(value) : null

const truncateText = (
  text: string | null,
): { text: string | null; truncated: boolean } => {
  if (text === null) {
    return { text, truncated: false }
  }
  const cut = cutToBytes(text, PUBLIC_MESSAGE_TEXT_MAX_BYTES)
  return { text: cut, truncated: cut.length < text.length }
}

const optionalString = z
  .string()
  .nullish()
  .transform((v) => v ?? null)

/** A coordinate as stored: a number (WhatsApp) or a numeric string (LINE, Zalo, Zalo Personal). */
const coordinateSchema = z
  .union([z.number(), z.string().trim().min(1).transform(Number)])
  .pipe(z.number().finite())

const templateKinds = z.enum(["whatsapp_template", "messenger_template"])

/**
 * Every `contentAttributes.type` with a reader. The one list: the readers
 * record below is typed over it, so a new kind without a reader does not
 * compile. Any other `type` (call permission request/reply, channel posts,
 * future kinds) is `unsupported`.
 */
const typedAttributeKinds = z.enum([
  "channel_order",
  "product_message",
  "reel_share",
  "shared_post",
  "story_mention",
  "story_reply",
  "template",
  "unsupported_content",
  "whatsapp_call",
  "whatsapp_flow_response",
  "whatsapp_payment_method",
  ...templateKinds.options,
])
type TypedAttributeKind = z.infer<typeof typedAttributeKinds>

const attributeSchemas = {
  call: z.object({
    direction: z.string(),
    status: z.string(),
    durationSeconds: z.number().optional(),
  }),
  formResponse: z.object({
    name: optionalString,
    flowResponse: z.record(z.string(), z.unknown()),
  }),
  paymentMethod: z.object({ paymentMethod: z.string() }),
  productMessage: z.object({
    sections: z.array(z.object({ items: z.array(z.unknown()) })).optional(),
    items: z.array(z.unknown()).optional(),
  }),
  sharedPost: z.object({
    sharedPost: z.object({ postId: z.string(), url: optionalString }),
  }),
  template: z.object({
    template: z
      .object({ name: optionalString, language: optionalString })
      .optional(),
  }),
  unsupported: z.object({ channelContentType: optionalString }),
} as const

const productMessageItemSchema = z.object({
  productId: z.string(),
  name: z.string(),
  price: z.number(),
  currency: z.string(),
  catalogReference: z.object({ retailerId: z.string() }),
})

const emailAttributesSchema = z.object({
  email: z.object({
    subject: optionalString,
    from: optionalString,
    to: z.array(z.string()).default([]),
    cc: z.array(z.string()).default([]),
  }),
})

const contactsAttributesSchema = z.object({
  contacts: z.array(
    z.object({
      name: z.object({ formatted_name: z.string().nullish() }).nullish(),
      phones: z.array(z.object({ phone: z.string().nullish() })).nullish(),
      emails: z.array(z.object({ email: z.string().nullish() })).nullish(),
    }),
  ),
})

const rawOrderAttributesSchema = z.object({
  catalog_id: z.string(),
  text: z.string().nullish(),
  product_items: z.array(
    z.object({
      product_retailer_id: z.string(),
      quantity: z.number(),
      item_price: z.number(),
      currency: z.string(),
    }),
  ),
})

const locationAttributesSchema = z.object({
  latitude: coordinateSchema,
  longitude: coordinateSchema,
  name: optionalString,
  address: optionalString,
})

const UNSUPPORTED: PublicMessageKind = {
  kind: "unsupported",
  channel_content_type: null,
}

const cappedStrings = (
  values: (string | null | undefined)[],
  max: number,
): string[] =>
  values
    .filter((value): value is string => Boolean(value))
    .slice(0, max)
    .map((value) => cap(value))

const capAnswer = (
  answer: z.infer<typeof formAnswerSchema>,
): z.infer<typeof formAnswerSchema> => {
  if (Array.isArray(answer)) {
    return answer
      .slice(0, MAX_NESTED_ITEMS)
      .map((item) => cap(item, MAX_FORM_ANSWER_LENGTH))
  }
  return typeof answer === "string"
    ? cap(answer, MAX_FORM_ANSWER_LENGTH)
    : answer
}

const sanitizeAnswers = (
  flowResponse: Record<string, unknown>,
): {
  answers: Record<string, z.infer<typeof formAnswerSchema>>
  truncated: boolean
} => {
  const entries = Object.entries(flowResponse)
  const answers: Record<string, z.infer<typeof formAnswerSchema>> = {}
  for (const [key, value] of entries.slice(0, MAX_FORM_ANSWERS)) {
    // The token is how the flow is identified internally; nested objects (files) are not answers.
    if (key === "flow_token") {
      continue
    }
    const parsed = formAnswerSchema.safeParse(value)
    if (parsed.success) {
      answers[cap(key)] = capAnswer(parsed.data)
    }
  }
  return { answers, truncated: entries.length > MAX_FORM_ANSWERS }
}

type AttributeReader = (
  raw: Record<string, unknown>,
  message: PublicMessageSource,
) => PublicMessageKind

/** A reader for a type that has no `type`-specific shape beyond its marker. */
const marker =
  (kind: "reel_share" | "story_mention"): AttributeReader =>
  () => ({ kind })

const readTemplateEntity: AttributeReader = (raw) => {
  const parsed = attributeSchemas.template.safeParse(raw)
  return parsed.success
    ? {
        kind: "template",
        name: capOrNull(parsed.data.template?.name),
        language: capOrNull(parsed.data.template?.language),
      }
    : UNSUPPORTED
}

/** One reader per `contentAttributes.type`; typed over `typedAttributeKinds`. */
const typedAttributeReaders: Record<TypedAttributeKind, AttributeReader> = {
  whatsapp_call: (raw) => {
    const parsed = attributeSchemas.call.safeParse(raw)
    return parsed.success
      ? {
          kind: "call",
          direction: cap(parsed.data.direction),
          status: cap(parsed.data.status),
          duration_seconds: parsed.data.durationSeconds ?? null,
        }
      : UNSUPPORTED
  },
  channel_order: (raw) =>
    isMessageChannelOrderEntity(raw)
      ? {
          kind: "order",
          note: null,
          title: capOrNull(raw.title),
          amount_text: cap(raw.amountText),
          items: [],
          truncated: false,
        }
      : UNSUPPORTED,
  whatsapp_flow_response: (raw) => {
    const parsed = attributeSchemas.formResponse.safeParse(raw)
    if (!parsed.success) {
      return UNSUPPORTED
    }
    const { answers, truncated } = sanitizeAnswers(parsed.data.flowResponse)
    return {
      kind: "form_response",
      name: capOrNull(parsed.data.name),
      answers,
      truncated,
    }
  },
  whatsapp_payment_method: (raw) => {
    const parsed = attributeSchemas.paymentMethod.safeParse(raw)
    return parsed.success
      ? {
          kind: "payment_method",
          payment_method: cap(parsed.data.paymentMethod),
        }
      : UNSUPPORTED
  },
  product_message: (raw) => {
    const parsed = isMessageProductEntity(raw)
      ? attributeSchemas.productMessage.safeParse(raw.payload)
      : undefined
    if (!parsed?.success) {
      return UNSUPPORTED
    }
    const candidates = [
      ...(parsed.data.items ?? []),
      ...(parsed.data.sections?.flatMap((section) => section.items) ?? []),
    ]
    const items = candidates.slice(0, MAX_LIST_ITEMS).flatMap((candidate) => {
      const item = productMessageItemSchema.safeParse(candidate)
      return item.success
        ? [
            {
              retailer_id: cap(item.data.catalogReference.retailerId),
              product_id: cap(item.data.productId),
              name: cap(item.data.name),
              price: item.data.price,
              currency: cap(item.data.currency),
            },
          ]
        : []
    })
    return {
      kind: "product",
      items,
      truncated: candidates.length > MAX_LIST_ITEMS,
    }
  },
  reel_share: marker("reel_share"),
  shared_post: (raw) => {
    const parsed = attributeSchemas.sharedPost.safeParse(raw)
    return parsed.success
      ? {
          kind: "shared_post",
          post_id: cap(parsed.data.sharedPost.postId),
          url: parsed.data.sharedPost.url
            ? cap(parsed.data.sharedPost.url, MAX_LINK_LENGTH)
            : null,
        }
      : UNSUPPORTED
  },
  story_mention: marker("story_mention"),
  story_reply: (raw) => {
    const story = getStoryReply(raw)
    return typeof story?.id === "string"
      ? { kind: "story_reply", story_id: cap(story.id) }
      : UNSUPPORTED
  },
  // The flow's own button/quick-reply/carousel message: its text is the content (no template name exists).
  template: (_raw, message) => ({
    kind: "text",
    ...truncateText(message.text),
  }),
  whatsapp_template: readTemplateEntity,
  messenger_template: readTemplateEntity,
  unsupported_content: (raw) => {
    const parsed = attributeSchemas.unsupported.safeParse(raw)
    return {
      kind: "unsupported",
      channel_content_type: parsed.success
        ? capOrNull(parsed.data.channelContentType)
        : null,
    }
  },
}

const readTypedAttribute = (
  type: string,
  raw: Record<string, unknown>,
  message: PublicMessageSource,
): PublicMessageKind => {
  const kind = typedAttributeKinds.safeParse(type)
  return kind.success
    ? typedAttributeReaders[kind.data](raw, message)
    : UNSUPPORTED
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined

/** Shapes stored under their own key, with no `type`. `undefined`: none of them. */
const readKeyedAttribute = (
  attributes: Record<string, unknown>,
  message: PublicMessageSource,
): PublicMessageKind | undefined => {
  const email = emailAttributesSchema.safeParse(attributes)
  if (email.success) {
    return {
      kind: "email",
      subject: capOrNull(email.data.email.subject),
      from: capOrNull(email.data.email.from),
      to: cappedStrings(email.data.email.to, MAX_LIST_ITEMS),
      cc: cappedStrings(email.data.email.cc, MAX_LIST_ITEMS),
      ...truncateText(message.text),
    }
  }
  const contacts = contactsAttributesSchema.safeParse(attributes)
  if (contacts.success) {
    return {
      kind: "contact_card",
      contacts: contacts.data.contacts.slice(0, MAX_LIST_ITEMS).map((card) => ({
        name: capOrNull(card.name?.formatted_name),
        phones: cappedStrings(
          (card.phones ?? []).map((entry) => entry.phone),
          MAX_NESTED_ITEMS,
        ),
        emails: cappedStrings(
          (card.emails ?? []).map((entry) => entry.email),
          MAX_NESTED_ITEMS,
        ),
      })),
      truncated: contacts.data.contacts.length > MAX_LIST_ITEMS,
    }
  }
  // The legacy `{ storyReply }` shape has no `type`.
  const story = getStoryReply(attributes)
  if (typeof story?.id === "string") {
    return { kind: "story_reply", story_id: cap(story.id) }
  }
  const inbound = getInboundOrder(attributes)
  if (inbound) {
    return {
      kind: "order",
      note: capOrNull(inbound.note),
      title: null,
      amount_text: null,
      items: inbound.items.slice(0, MAX_LIST_ITEMS).map((item) => ({
        retailer_id: cap(item.catalogReference.retailerId),
        name: capOrNull(item.product?.name),
        quantity: item.quantity,
        item_price: item.itemPrice,
        currency: cap(item.currency),
      })),
      truncated: inbound.items.length > MAX_LIST_ITEMS,
    }
  }
  const referred = getReferredProduct(attributes)
  if (referred) {
    return {
      kind: "product",
      items: [
        {
          retailer_id: cap(referred.catalogReference.retailerId),
          product_id: capOrNull(referred.product?.productId),
          name: capOrNull(referred.product?.name),
          price: referred.product?.price ?? null,
          currency: capOrNull(referred.product?.currency),
        },
      ],
      truncated: false,
    }
  }
  const order = rawOrderAttributesSchema.safeParse(attributes)
  if (order.success) {
    return {
      kind: "order",
      note: capOrNull(order.data.text),
      title: null,
      amount_text: null,
      items: order.data.product_items.slice(0, MAX_LIST_ITEMS).map((item) => ({
        retailer_id: cap(item.product_retailer_id),
        name: null,
        quantity: item.quantity,
        item_price: item.item_price,
        currency: cap(item.currency),
      })),
      truncated: order.data.product_items.length > MAX_LIST_ITEMS,
    }
  }
}

const readLocation = (
  attributes: Record<string, unknown> | undefined,
): PublicMessageKind => {
  const parsed = locationAttributesSchema.safeParse(attributes)
  return parsed.success
    ? {
        kind: "location",
        latitude: parsed.data.latitude,
        longitude: parsed.data.longitude,
        name: capOrNull(parsed.data.name),
        address: capOrNull(parsed.data.address),
      }
    : UNSUPPORTED
}

const readKind = (
  message: PublicMessageSource,
  tap: ButtonTap | undefined,
): PublicMessageKind => {
  const attributes = asRecord(message.contentAttributes)
  // Precedence: a known attribute kind, a tapped button, location, media, text.
  if (attributes) {
    if (typeof attributes.type === "string") {
      return readTypedAttribute(attributes.type, attributes, message)
    }
    const keyed = readKeyedAttribute(attributes, message)
    if (keyed) {
      return keyed
    }
  }
  if (tap) {
    return { kind: "button_reply", title: cap(tap.title) }
  }
  if (message.contentType === "location") {
    return readLocation(attributes)
  }
  const body = truncateText(message.text)
  return message.attachments.length > 0
    ? { kind: "media", ...body }
    : { kind: "text", ...body }
}

const sizeOf = (value: unknown): number => byteLength(JSON.stringify(value))

/** Object-valued fields that are collections of entries (not fixed shapes), so they can lose entries too. */
const ENTRY_COLLECTION_FIELDS = new Set(["answers"])

const halveCount = (length: number): number =>
  Math.max(1, Math.ceil(length / 2))

/** Halves every list and entry collection (keeping at least one item), the cheapest way to shed bulk from any list-bearing kind. */
const halveCollections = (value: unknown, field?: string): unknown => {
  if (Array.isArray(value)) {
    return value
      .slice(0, halveCount(value.length))
      .map((item) => halveCollections(item))
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
    const kept = ENTRY_COLLECTION_FIELDS.has(field ?? "")
      ? entries.slice(0, halveCount(entries.length))
      : entries
    return Object.fromEntries(
      kept.map(([key, inner]) => [key, halveCollections(inner, key)]),
    )
  }
  return value
}

/**
 * Keeps the content under `PUBLIC_MESSAGE_CONTENT_MAX_BYTES`: first the text
 * gives way, then every list is halved, marking `truncated` where the kind has
 * the flag. A content that still cannot fit becomes `unsupported`. Never throws.
 */
const fitBudget = (content: PublicMessageContent): PublicMessageContent => {
  let current: Record<string, unknown> = { ...content }
  for (
    let attempt = 0;
    attempt < MAX_DEGRADE_ATTEMPTS &&
    sizeOf(current) > PUBLIC_MESSAGE_CONTENT_MAX_BYTES;
    attempt++
  ) {
    const overshoot = sizeOf(current) - PUBLIC_MESSAGE_CONTENT_MAX_BYTES
    const text = current.text
    const next: Record<string, unknown> =
      typeof text === "string" && byteLength(text) > overshoot
        ? {
            ...current,
            text: cutToBytes(
              text,
              byteLength(text) - overshoot - TEXT_CUT_SAFETY_BYTES,
            ),
          }
        : (halveCollections(current) as Record<string, unknown>)
    current = "truncated" in current ? { ...next, truncated: true } : next
  }
  const fitted = publicMessageContentSchema.safeParse(current)
  return fitted.success &&
    sizeOf(fitted.data) <= PUBLIC_MESSAGE_CONTENT_MAX_BYTES
    ? fitted.data
    : {
        kind: "unsupported",
        channel_content_type: content.kind,
        attachments: [],
      }
}

/**
 * Maps a stored message to its public content. `tap` is the descriptor of a
 * visible button the contact tapped (the message itself is stored as plain
 * text); without it a tap reads as `text`.
 */
export const toPublicMessageContent = (
  message: PublicMessageSource,
  tap?: ButtonTap,
): PublicMessageContent =>
  fitBudget({
    ...readKind(message, tap),
    attachments: message.attachments
      .slice(0, MAX_ATTACHMENTS)
      .map((attachment) => ({
        id: attachment.id,
        type: attachment.fileType,
        mime_type: cap(attachment.mimeType),
        name: capOrNull(attachment.name),
        size: attachment.size,
      })),
  })
