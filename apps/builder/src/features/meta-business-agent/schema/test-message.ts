import { HANDOVER_REASONS } from "@chatbotx.io/business/meta-business-agent/schema"
import { z } from "zod"

export const MAX_TEST_MESSAGE_LENGTH = 1000
// The id goes into a lock key and back to Meta: a bounded, plain charset.
const MAX_CONVERSATION_ID_LENGTH = 256
const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9_.:-]+$/

export const sendTestMessageShape = {
  message: z
    .string()
    .min(1)
    .max(MAX_TEST_MESSAGE_LENGTH)
    .describe(
      `What a customer would write, up to ${MAX_TEST_MESSAGE_LENGTH} characters.`,
    ),
  conversationId: z
    .string()
    .max(MAX_CONVERSATION_ID_LENGTH)
    .regex(CONVERSATION_ID_PATTERN)
    .optional()
    .describe(
      "The `conversationId` of the previous reply, to continue the same test chat. Omit it to start a new one.",
    ),
}

const componentId = z
  .string()
  .nullable()
  .describe("Meta's id of the component, when it has one.")

const replyButtonsComponent = z.object({
  type: z.literal("replyButtons"),
  id: componentId,
  bodyText: z.string(),
  buttons: z.array(z.string()),
})
const listComponent = z.object({
  type: z.literal("list"),
  id: componentId,
  bodyText: z.string(),
  buttonText: z.string(),
  rows: z.array(
    z.object({ title: z.string(), description: z.string().nullable() }),
  ),
})
const ctaUrlComponent = z.object({
  type: z.literal("ctaUrl"),
  id: componentId,
  bodyText: z.string(),
  buttonLabel: z.string(),
  host: z
    .string()
    .nullable()
    .describe("The link's host; the URL is never shown."),
})
const catalogMessageComponent = z.object({
  type: z.literal("catalogMessage"),
  id: componentId,
  bodyText: z.string(),
})
const multiProductComponent = z.object({
  type: z.literal("multiProduct"),
  id: componentId,
  headerText: z.string(),
  bodyText: z.string(),
  productRetailerIds: z.array(z.string()),
})
const mediaComponent = z.object({
  type: z.enum(["image", "video"]),
  id: componentId,
  caption: z.string().nullable(),
  host: z.string().nullable(),
})
const documentComponent = z.object({
  type: z.literal("document"),
  id: componentId,
  fileName: z.string().nullable(),
  caption: z.string().nullable(),
  host: z.string().nullable(),
})
const locationComponent = z.object({
  type: z.literal("location"),
  id: componentId,
  name: z.string().nullable(),
  address: z.string().nullable(),
  latitude: z.number(),
  longitude: z.number(),
})
const locationRequestComponent = z.object({
  type: z.literal("locationRequest"),
  id: componentId,
  bodyText: z.string(),
})
const quickReplyCarouselComponent = z.object({
  type: z.enum(["carouselQuickReply", "carouselMultiQuickReply"]),
  id: componentId,
  bodyText: z.string(),
  cards: z.array(
    z.object({
      text: z.string(),
      imageHost: z.string().nullable(),
      buttons: z.array(z.string()),
    }),
  ),
})
const urlCarouselComponent = z.object({
  type: z.literal("carouselUrl"),
  id: componentId,
  bodyText: z.string(),
  cards: z.array(
    z.object({
      text: z.string(),
      imageHost: z.string().nullable(),
      buttonLabel: z.string(),
      host: z.string().nullable(),
    }),
  ),
})
const flowComponent = z.object({
  type: z.literal("flow"),
  id: componentId,
  flowId: z.number(),
})
const unsupportedComponent = z.object({
  type: z.literal("unsupported"),
  id: componentId,
  originalType: z
    .string()
    .describe("The type Meta sent, which this platform cannot show."),
})

/** What a simulated reply would show the customer. Media is never fetched: only text and hosts. */
const testUiComponent = z.discriminatedUnion("type", [
  replyButtonsComponent,
  listComponent,
  ctaUrlComponent,
  catalogMessageComponent,
  multiProductComponent,
  mediaComponent,
  documentComponent,
  locationComponent,
  locationRequestComponent,
  quickReplyCarouselComponent,
  urlCarouselComponent,
  flowComponent,
  unsupportedComponent,
])

export const testReplyResource = z.object({
  messageId: z.string().describe("Meta's id of this reply."),
  reply: z.string(),
  conversationId: z.string(),
  quickReplies: z.array(z.string()),
  handoverReason: z
    .enum(HANDOVER_REASONS)
    .nullable()
    .describe("Set when the agent would hand the customer to a person."),
  noReplyReason: z
    .string()
    .nullable()
    .describe("Why the agent chose not to answer, when `reply` is empty."),
  productVariantIds: z
    .array(z.string())
    .describe("Store product variants the agent offered."),
  uiComponents: z
    .array(testUiComponent)
    .describe(
      "Interactive elements the reply would carry, as a simple preview.",
    ),
  repliedAt: z.coerce
    .date()
    .nullable()
    .describe(
      "When Meta produced the reply, or null when it sent no time. A test turn started shortly before it.",
    ),
  simulated: z
    .literal(true)
    .describe(
      "Always true: a test reply is simulated and does not confirm delivery to a real customer.",
    ),
})

export type TestReplyResource = z.infer<typeof testReplyResource>
