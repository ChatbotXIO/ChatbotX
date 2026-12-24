import { deriveAdSourcePlatform } from "@chatbotx.io/business/referral"
import {
  contentTypes,
  echoOrigins,
  type IncomingCommerceEvent,
  type IncomingContact,
  type IncomingMessage,
  type MessageHandlers,
  type MessageReferral,
  messageTypes,
} from "@chatbotx.io/sdk"
import { extractInvisibleGoogleClick } from "@chatbotx.io/utils/google-click"
import type { ServerMessage, ServerMessageTypes } from "whatsapp-api-js/types"
import { z } from "zod"
import { getWhatsappClient } from "../../client"
import {
  isStandbyEchoItem,
  isTemplateEcho,
  parseStandbyEcho,
  readThreadControlReceiveInfo,
} from "../../lib/conversation-routing"
import { extractWhatsappUserIdentity } from "../../lib/raw-identity"
import {
  buildSmbEchoContact,
  readSmbEchoMedia,
  readSmbEchoText,
  readSmbMessageEchoPayload,
  type SmbMessageEchoEnvelope,
  type SmbMessageEchoPayload,
} from "../../lib/smb-message-echo"
import { asString } from "../../lib/value"
import type { WhatsappAuthValue, WhatsappWebhookEvent } from "../../schema"
import { readFlowResponseMedia } from "./incoming-flow-media"
import {
  parseAudioMessage,
  parseDocumentMessage,
  parseImageMessage,
  parseStickerMessage,
  parseVideoMessage,
} from "./incoming-media"
import { readInteractiveReply, readTemplateButtonReply } from "./incoming-reply"
import type {
  IncomingMessageFragment,
  WhatsappMessageParser,
} from "./message-parser-types"

type WhatsappReferralPayload = Record<string, unknown> & {
  ctwa_clid?: string
  source_url?: string
  /**
   * Stored verbatim as `referral.source` below — WhatsApp has no `source` field
   * of its own. Left as a bare `string`: every Meta webhook reference writes
   * this as a literal `"ad"` and gives it no parameter entry, so the value set
   * is undocumented and nothing here may key a decision on it.
   */
  source_type?: string
  source_id?: string
  headline?: string
  body?: string
  media_type?: string
  image_url?: string
  video_url?: string
  thumbnail_url?: string
}

const getWhatsappReferral = (
  message: WhatsappWebhookEvent["message"],
): MessageReferral | null => {
  const referral = (message as { referral?: WhatsappReferralPayload }).referral
  if (!referral) {
    return null
  }

  return {
    ref: asString(referral.source_id),
    source: asString(referral.source_type),
    type: asString(referral.source_type),
    adId: asString(referral.source_id),
    adTitle: asString(referral.headline),
    adBody: asString(referral.body),
    sourceUrl: asString(referral.source_url),
    sourcePlatform: deriveAdSourcePlatform(asString(referral.source_url)),
    ctwaClid: asString(referral.ctwa_clid),
    photoUrl: asString(referral.image_url) ?? asString(referral.thumbnail_url),
    videoUrl: asString(referral.video_url),
    raw: referral,
  }
}

/** Meta's message timestamp (Unix seconds); unusable -> the clock. */
const whatsappTimestampToDate = (
  timestamp: unknown,
  now = new Date(),
): Date => {
  const seconds = Number(timestamp)
  return Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000)
    : now
}

const REF_PREFIX = "/ref-"

const parseTextMessage: WhatsappMessageParser<"text"> = (
  message,
  { receivedAt },
) => {
  // Google's Click-to-Message ads hide the click id in invisible characters of
  // the starter text. Only a run that decodes to a valid payload is stripped,
  // so ordinary text (including Japanese IVS sequences) is never altered.
  const { text: body, googleReferral } = extractInvisibleGoogleClick(
    message.text.body,
    receivedAt,
  )
  const googleClick = googleReferral ?? undefined
  return body.startsWith(REF_PREFIX)
    ? { ref: body.slice(REF_PREFIX.length), googleClick }
    : { text: body, googleClick }
}

const parseLocationMessage: WhatsappMessageParser<"location"> = (message) => {
  const attached = message.location
  const label = [attached.name, attached.address].filter(Boolean).join(": ")

  return {
    contentType: contentTypes.enum.location,
    // `[...].join(": ") ?? "Received location"` never fell back — `join`
    // never returns null/undefined — so a location with neither field used to
    // silently produce `""`. Fixed here (owner decision, 2026-07-31).
    text: label || "Received location",
    contentAttributes: attached,
  }
}

const parseContactsMessage: WhatsappMessageParser<"contacts"> = (message) => ({
  text: "Received contacts",
  contentAttributes: { contacts: message.contacts },
})

const nonEmptyString = z.string().min(1)

const orderCommerceSchema = z.object({
  catalog_id: nonEmptyString,
  text: z.string().nullish(),
  product_items: z.array(z.unknown()),
})

const orderItemSchema = z.object({
  product_retailer_id: nonEmptyString,
  quantity: z.number().finite(),
  item_price: z.number().finite(),
  currency: z.string(),
})

/**
 * The cart as a channel-neutral commerce event. Meta documents every field, but
 * one malformed item must not drop the others, so items are kept one by one; a
 * cart with no catalog or no usable item reports nothing.
 */
const readOrderCommerce = (
  order: unknown,
): IncomingCommerceEvent | undefined => {
  const parsedOrder = orderCommerceSchema.safeParse(order)
  if (!parsedOrder.success) {
    return
  }
  const items = parsedOrder.data.product_items.flatMap((candidate) => {
    const item = orderItemSchema.safeParse(candidate)
    return item.success
      ? [
          {
            catalogId: parsedOrder.data.catalog_id,
            retailerId: item.data.product_retailer_id,
            quantity: item.data.quantity,
            itemPrice: item.data.item_price,
            currency: item.data.currency,
          },
        ]
      : []
  })
  return items.length === 0
    ? undefined
    : {
        kind: "cartSent",
        catalogId: parsedOrder.data.catalog_id,
        note: parsedOrder.data.text || null,
        items,
      }
}

/**
 * An order has no text of its own, so without a readable one the inbox shows an
 * empty bubble and keywords/AI have nothing to read. One line per product, then
 * the customer's note when there is one; the full order stays in
 * `contentAttributes` for anything that needs more than this summary.
 */
const parseOrderMessage: WhatsappMessageParser<"order"> = (message) => {
  const { product_items: items, text: note } = message.order
  const lines = [
    "Received order",
    // Meta always sends the items, but a parser that throws would drop the
    // whole message, which is worse than a summary without them.
    ...(items ?? []).map(
      (item) =>
        `${item.product_retailer_id} × ${item.quantity} (${item.item_price} ${item.currency})`,
    ),
    ...(note ? [note] : []),
  ]

  return {
    text: lines.join("\n"),
    contentAttributes: message.order,
    commerce: readOrderCommerce(message.order),
  }
}

const referredProductSchema = z.object({
  catalog_id: nonEmptyString,
  product_retailer_id: nonEmptyString,
})

/**
 * "Message business" on a catalog, single- or multi-product message: Meta's text
 * messages webhook reference documents `context.referred_product` on the text
 * message that button sends, and on no other message type, so only a text
 * message is read. `context` is only cast to a type by the webhook schema, so
 * the product is validated here.
 */
const readReferredProductCommerce = (
  message: WhatsappWebhookEvent["message"],
): IncomingCommerceEvent | undefined => {
  if (message.type !== "text") {
    return
  }
  const referred = referredProductSchema.safeParse(
    message.context?.referred_product,
  )
  return referred.success
    ? {
        kind: "productInquiry",
        product: {
          catalogId: referred.data.catalog_id,
          retailerId: referred.data.product_retailer_id,
        },
      }
    : undefined
}

/**
 * The id of the message a reply answers (`context.id`). Parsers are typed with
 * their message type's own fields, but they get the whole webhook message, so
 * `context` is read through `ServerMessage`.
 */
const readContextMessageId = (message: object): string | null =>
  asString((message as Pick<ServerMessage, "context">).context?.id)

const parseInteractiveMessage: WhatsappMessageParser<"interactive"> = async (
  message,
  deps,
) => {
  const reply = readInteractiveReply(
    message.interactive,
    readContextMessageId(message),
  )
  // A Flow answer can carry uploaded files (PhotoPicker / DocumentPicker).
  const flowMedia = await readFlowResponseMedia(
    deps.ctx,
    reply.contentAttributes,
  )
  return {
    text: reply.text,
    postbackAction: reply.postbackAction,
    templateFlowToken: reply.templateFlowToken,
    buttonTitle: reply.buttonTitle,
    contentAttributes: reply.contentAttributes,
    ...flowMedia,
  }
}

const parseButtonMessage: WhatsappMessageParser<"button"> = (message) => {
  const reply = readTemplateButtonReply(message.button)
  return {
    text: reply.text,
    postbackAction: reply.postbackAction,
    buttonTitle: reply.buttonTitle,
  }
}

/**
 * One parser per WhatsApp message type — a Strategy table replacing the old
 * nested `switch`, mirroring `routableHandleAccessors`
 * (`packages/flow-config/src/routable-handle.ts:296`), this repo's existing
 * pattern for "look up the handler for a discriminant".
 *
 * System messages are filtered and queued separately by the webhook handler,
 * and reactions are routed to the `messageReaction` job there.
 * Other unlisted types (`request_welcome`, and anything Meta adds
 * later) fall through to the generic label in `receiveMessage` below, matching
 * the old `default` branch exactly.
 */
const messageParsers: {
  readonly [Type in ServerMessageTypes["type"]]?: WhatsappMessageParser<Type>
} = {
  text: parseTextMessage,
  location: parseLocationMessage,
  contacts: parseContactsMessage,
  order: parseOrderMessage,
  interactive: parseInteractiveMessage,
  button: parseButtonMessage,
  audio: parseAudioMessage,
  document: parseDocumentMessage,
  image: parseImageMessage,
  sticker: parseStickerMessage,
  video: parseVideoMessage,
}

type WhatsappReceiveMessageHandler =
  MessageHandlers<WhatsappAuthValue>["receiveMessage"]
type WhatsappReceiveMessageResult = Awaited<
  ReturnType<WhatsappReceiveMessageHandler>
>

/**
 * What an echo contributes to the stored message: its text, or the media the
 * live media parser downloaded for it.
 */
const readSmbEchoFragment = async (props: {
  ctx: Parameters<WhatsappReceiveMessageHandler>[0]["ctx"]
  echo: SmbMessageEchoEnvelope
}): Promise<IncomingMessageFragment> => {
  const { ctx, echo } = props
  const content = readSmbEchoMedia(echo)
  const parse = content ? messageParsers[content.mediaType] : undefined
  if (!(content && parse)) {
    return { text: readSmbEchoText(echo) }
  }
  // Same documented assertion as the customer path: the registry key is the
  // media type just read, which TypeScript cannot prove through the lookup.
  return await parse({ [content.mediaType]: content.media } as never, {
    ctx,
    whatsappClient: getWhatsappClient(ctx.auth),
    receivedAt: new Date(),
  })
}

/**
 * A message the business sent from the WhatsApp Business app or a linked
 * device, as an outgoing first-party message on the customer it went to.
 *
 * Media goes through the same live parsers as a customer's media (download and
 * storage included), but only what is storable is kept: the parsers also read
 * customer-only data (a referral, a Google click, a postback, a flow token)
 * that an echo must never carry into the conversation.
 */
const parseSmbMessageEcho = async (props: {
  ctx: Parameters<WhatsappReceiveMessageHandler>[0]["ctx"]
  payload: SmbMessageEchoPayload
}): Promise<WhatsappReceiveMessageResult> => {
  const { ctx, payload } = props
  const { echo } = payload
  const fragment = await readSmbEchoFragment({ ctx, echo })

  // Only what is storable is kept: a parser's referral, Google click, postback
  // or flow token belongs to a customer's message, never to an echo.
  const message: IncomingMessage = {
    sourceId: echo.id,
    messageType: messageTypes.enum.outgoing,
    contentType: fragment.contentType ?? contentTypes.enum.text,
    text: fragment.text,
    attachments: fragment.attachments,
    contentAttributes: fragment.contentAttributes,
  }

  return {
    message,
    contact: buildSmbEchoContact(echo, payload.contact),
    postbackAction: null,
    quickReplyAction: null,
    ref: null,
    echoOrigin: echoOrigins.enum.firstParty,
  }
}

export const receiveMessage: MessageHandlers<WhatsappAuthValue>["receiveMessage"] =
  async (props) => {
    const {
      ctx,
      data: { payload },
    } = props

    const smbMessageEcho = readSmbMessageEchoPayload(payload)
    if (smbMessageEcho) {
      return await parseSmbMessageEcho({ ctx, payload: smbMessageEcho })
    }

    const data = payload as WhatsappWebhookEvent
    const threadControl = readThreadControlReceiveInfo(data.raw)

    // A standby echo is a partner's outgoing message, not a customer message:
    // its "message" is the Send API body, so it never reaches the type parsers.
    // Only the owner (or the escalation partner, whose send takes the thread)
    // can send a Service message, so a Service echo means another app owns the
    // thread. A template echo means nothing: any partner may send templates and
    // they never change ownership (Meta thread lifecycle; Testing Guide SC-1
    // step 3 "It is still the owner", SC-4 step 1 "The thread stays Idle").
    if (
      threadControl?.delivery === "standby" &&
      isStandbyEchoItem(data.message)
    ) {
      const echo = parseStandbyEcho(data.message as Record<string, unknown>)
      return {
        message: echo.message,
        contact: echo.contact,
        postbackAction: null,
        quickReplyAction: null,
        ref: null,
        echoOrigin: echoOrigins.enum.thirdParty,
        threadControl: isTemplateEcho(data.message)
          ? { ...threadControl, signalsOwnership: false }
          : threadControl,
      }
    }

    const whatsappClient = getWhatsappClient(ctx.auth)
    const metaReferral = getWhatsappReferral(data.message)

    const message: IncomingMessage = {
      sourceId: data.message.id,
      messageType: messageTypes.enum.incoming,
      contentType: contentTypes.enum.text,
    }
    const { sourceUserId, sourceParentUserId, sourceUsername } =
      extractWhatsappUserIdentity(data.raw)
    // Username adopters: Meta sends an empty `from` (phone hidden) alongside
    // a BSUID in `contacts[0].user_id`. Fall back to the BSUID as the
    // contact's identity so the row is BSUID-keyed instead of empty-keyed
    // (D2 in the BSUID plan — no phone regex sniffing, deterministic on
    // `from` being empty).
    const contact: IncomingContact = {
      sourceId: asString(data.from) ?? sourceUserId ?? "",
      firstName: data.name,
      ...(data.name ? { displayName: data.name } : {}),
      ...(sourceUserId ? { sourceUserId } : {}),
      ...(sourceParentUserId ? { sourceParentUserId } : {}),
      ...(sourceUsername ? { sourceUsername } : {}),
    }

    const parse = messageParsers[data.message.type]
    // The registry key is the discriminant just read off `data.message`, so
    // the pairing is sound; TypeScript cannot prove it through the lookup —
    // same documented-assertion pattern as `readInteractiveReply`.
    const fragment: IncomingMessageFragment = parse
      ? await parse(data.message as never, {
          ctx,
          whatsappClient,
          receivedAt: whatsappTimestampToDate(data.message.timestamp),
        })
      : {
          // No label text, like Messenger and TikTok: the inbox renders the
          // "view it in the app" notice for this marker.
          contentAttributes: {
            type: "unsupported_content",
            channelContentType: data.message.type,
          },
        }

    const referral: MessageReferral | null = fragment.googleClick
      ? {
          ...metaReferral,
          ...fragment.googleClick,
        }
      : metaReferral

    // A cart (`order`) and a product question (`text`) are different message
    // types, so at most one of the two applies.
    const commerce =
      fragment.commerce ?? readReferredProductCommerce(data.message)

    if (fragment.text !== undefined) {
      message.text = fragment.text
    }
    if (fragment.contentType) {
      message.contentType = fragment.contentType
    }
    if (fragment.attachments) {
      message.attachments = fragment.attachments
    }
    if (fragment.contentAttributes) {
      message.contentAttributes = fragment.contentAttributes
    }

    return {
      message,
      contact,
      postbackAction: fragment.postbackAction ?? null,
      templateFlowToken: fragment.templateFlowToken ?? null,
      quickReplyAction: null,
      ref: fragment.ref ?? referral?.ref ?? null,
      referralSource: referral?.source ?? null,
      referral,
      buttonTitle: fragment.buttonTitle ?? null,
      ...(commerce ? { commerce } : {}),
      ...(threadControl ? { threadControl } : {}),
    }
  }
