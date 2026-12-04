import {
  buttonStyles,
  buttonTypes,
  mediaNoteStepTypes,
  productMessageConditions,
  sendProductsDisplays,
  textFormattingDeliveries,
  waTemplateParamsSchema,
} from "@chatbotx.io/flow-config"
import { channelTypes } from "@chatbotx.io/utils/channel"
import {
  channelPostContentTypes,
  channelPostShareModes,
} from "@chatbotx.io/utils/channel-post"
import { textFormatStyles } from "@chatbotx.io/utils/text-formatting"
import { z } from "zod"

const productMessageConditionSchema = z.enum(productMessageConditions)

const productMessageTextRuleSchema = z
  .object({
    max: z.number().describe("Maximum characters."),
    allowedWhen: productMessageConditionSchema.describe(
      "When the field may be set.",
    ),
    requiredWhen: productMessageConditionSchema.describe(
      "When the field must be set.",
    ),
  })
  .describe("Rule for one text field. A field with no rule is not allowed.")

const productDisplayRuleSchema = z.object({
  minProducts: z.number().describe("Fewest products in the message."),
  maxProducts: z.number().describe("Most products in the message."),
  maxSections: z.number().describe("Most sections."),
  header: productMessageTextRuleSchema.optional(),
  body: productMessageTextRuleSchema.optional(),
  footer: productMessageTextRuleSchema.optional(),
  sectionTitle: productMessageTextRuleSchema.optional(),
})

const textFormattingSupportSchema = z
  .object({
    delivery: z
      .enum(textFormattingDeliveries)
      .describe(
        "How the text reaches the channel. `native`: sent in the channel's own reading of the syntax; the channel may still remove markers it does not render. `converted`: rewritten into the channel's own syntax at send time. `rendered`: the platform's own widget renders the formatting.",
      ),
    styles: z
      .array(textFormatStyles)
      .describe(
        "Styles that render on this channel. Authors write them in WhatsApp syntax inside the plain `text` string: `*bold*`, `_italic_`, `~strikethrough~`, `` `inlineCode` ``, ``` ```monospace``` ```, `> quote` lines, `- bullet` lines and `1. numbered` lines. A style in neither `styles` nor `removedStyles` is sent as typed, markers included.",
      ),
    removedStyles: z
      .array(textFormatStyles)
      .describe(
        "Styles whose markers this channel removes at send time: the text is kept, unformatted (e.g. Messenger sends `` `code` `` as `code`).",
      ),
    nestsStyles: z
      .boolean()
      .describe(
        "False when the channel renders only the outermost of nested styles: on Messenger `*_text_*` shows bold, with the `_` as typed.",
      ),
  })
  .nullable()
  .describe(
    "Message text formatting of a channel, or null when the channel does not format text (markers are sent as typed). Omnichannel has no formatting of its own (null): its text is converted per contact channel, so read `textFormattingByChannel`. Informational: it never blocks publish. Write formatting in WhatsApp syntax inside `text`; no extra field is needed.",
  )

export type CapabilitiesTextFormatting = z.infer<
  typeof textFormattingSupportSchema
>

const capabilitiesChannelPolicySchema = z.object({
  policyVersion: z.number(),
  unsupportedSteps: z.array(z.string()),
  noButtonSteps: z.array(z.string()),
  nativeButtonTypes: z
    .array(buttonTypes)
    .describe(
      "Button types this channel renders as its own control (`callPhoneNumber` dials on tap, `copyText` copies its text on tap). A button type not listed is sent as a reply button.",
    ),
  buttonStyles: z
    .object({
      options: z
        .array(buttonStyles)
        .describe("Values a button's `style` may take on this channel."),
      default: buttonStyles.describe(
        "Style of a button whose `style` is omitted.",
      ),
    })
    .nullable()
    .describe(
      "Button styles this channel renders on step and card buttons (set a button's `style`), or null when it has none and ignores `style`. A style never blocks publish.",
    ),
  textFormatting: textFormattingSupportSchema,
  limits: z.object({
    buttonCount: z
      .number()
      .describe(
        "Most buttons on one text or media step (on channels that share slots, counting the node's quick replies on a text step).",
      ),
    cardButtonCount: z
      .number()
      .describe(
        "Most buttons on one card: a `sendCard` step and each card of a `sendCarousel`.",
      ),
    buttonLabel: z.number(),
    cardTitle: z.number().optional(),
    text: z.number(),
    viewCatalog: z.object({ footer: z.number(), text: z.number() }).optional(),
    caption: z
      .number()
      .optional()
      .describe(
        "Most characters in the `caption` of a `sendImage` / `sendVideo` step. Absent when the channel cannot send a caption on a media message; publish then refuses one.",
      ),
  }),
  mediaNotes: z
    .array(z.enum(mediaNoteStepTypes))
    .describe(
      "Media steps this channel can send as a note when `asNote` is true: `sendAudio` as a voice message, `sendVideo` as a round video message. Empty when the channel has no notes; publish then refuses `asNote`.",
    ),
  productMessages: z
    .object({
      displays: z
        .partialRecord(sendProductsDisplays, productDisplayRuleSchema)
        .describe(
          "Rules per `sendProducts` display. A display missing here is not supported on this channel.",
        ),
    })
    .optional()
    .describe(
      "Present only on channels that can send products with the `sendProducts` step.",
    ),
  channelPostShare: z
    .object({
      mode: z
        .enum(channelPostShareModes)
        .describe(
          "`nativeMedia`: the platform's own post card. `textLink`: a text with the post's name and link.",
        ),
      contentTypes: z
        .array(channelPostContentTypes)
        .describe("The post kinds this channel can send."),
    })
    .optional()
    .describe(
      "Present only on channels that can send one of the business's posts (the `sendChannelPost` step, and `channelPost` on `messages.create`). Pick ids from `channelPostManagement.list` with `shareableOnly=true`.",
    ),
})

export const capabilitiesInboxSchema = z
  .object({
    id: z.string().describe("Inbox ID."),
    name: z.string().describe("Inbox name."),
    channel: z.string().describe("Inbox channel."),
  })
  .describe("An inbox available in the workspace.")
export type CapabilitiesInbox = z.infer<typeof capabilitiesInboxSchema>

export const capabilitiesTemplateSchema = z
  .object({
    id: z.string().describe("WhatsApp message template ID."),
    name: z.string().describe("WhatsApp message template name."),
    language: z.string().describe("WhatsApp message template language."),
    status: z
      .string()
      .describe(
        "WhatsApp message template status. Actual values are APPROVED, PENDING, or REJECTED.",
      ),
    params: waTemplateParamsSchema.describe(
      "Parameters required to send the WhatsApp message template.",
    ),
  })
  .describe("A WhatsApp message template available in the workspace.")
export type CapabilitiesTemplate = z.infer<typeof capabilitiesTemplateSchema>

export const capabilitiesFieldSchema = z
  .object({
    id: z.string().describe("Field ID."),
    name: z.string().describe("Field name."),
    type: z.string().describe("Field value type."),
  })
  .describe("A custom or bot field available in the workspace.")
export type CapabilitiesField = z.infer<typeof capabilitiesFieldSchema>

export const capabilitiesNamedEntitySchema = z
  .object({
    id: z.string().describe("Entity ID."),
    name: z.string().describe("Entity name."),
  })
  .describe("A named workspace entity.")
export type CapabilitiesNamedEntity = z.infer<
  typeof capabilitiesNamedEntitySchema
>

export const capabilitiesFlowSpecStepTypeSchema = z
  .object({
    type: z.string().describe("Flow-spec step type."),
    description: z.string().describe("How to use this flow-spec step type."),
  })
  .describe("A flow-spec step type supported by the flow authoring DSL.")
export type CapabilitiesFlowSpecStepType = z.infer<
  typeof capabilitiesFlowSpecStepTypeSchema
>

export const capabilitiesFlowSpecSchema = z
  .object({
    stepTypes: z
      .array(capabilitiesFlowSpecStepTypeSchema)
      .describe("Supported flow-spec step types."),
    waitUnits: z.array(z.string()).describe("Supported wait-step delay units."),
    channels: z.array(z.string()).describe("Supported flow channels."),
    policyVersion: z.number().describe("Channel policy version."),
    textFormattingByChannel: z
      .record(channelTypes, textFormattingSupportSchema)
      .describe(
        "Text formatting of every channel, so an omnichannel flow can be checked per channel: it renders only where a channel's entry is not null.",
      ),
    selectedChannelPolicy: capabilitiesChannelPolicySchema
      .optional()
      .describe("Machine-readable policy for the requested channel."),
  })
  .describe("Reference data for authoring a flow spec.")
export type CapabilitiesFlowSpec = z.infer<typeof capabilitiesFlowSpecSchema>

export const capabilitiesResponseSchema = z
  .object({
    inboxes: z
      .array(capabilitiesInboxSchema)
      .optional()
      .describe("Inboxes available in the workspace."),
    templates: z
      .array(capabilitiesTemplateSchema)
      .optional()
      .describe("WhatsApp message templates available in the workspace."),
    customFields: z
      .array(capabilitiesFieldSchema)
      .optional()
      .describe("Custom fields available in the workspace."),
    botFields: z
      .array(capabilitiesFieldSchema)
      .optional()
      .describe("Bot fields available as reference data only."),
    tags: z
      .array(capabilitiesNamedEntitySchema)
      .optional()
      .describe("Tags available in the workspace."),
    aiAgents: z
      .array(capabilitiesNamedEntitySchema)
      .optional()
      .describe("AI agents available in the workspace."),
    sequences: z
      .array(capabilitiesNamedEntitySchema)
      .optional()
      .describe("Sequences available in the workspace."),
    flows: z
      .array(capabilitiesNamedEntitySchema)
      .optional()
      .describe("Flows available in the workspace."),
    flowSpec: capabilitiesFlowSpecSchema
      .optional()
      .describe("Reference data for authoring a flow spec."),
  })
  .describe("Workspace capabilities available to an agent.")
export type CapabilitiesResponse = z.infer<typeof capabilitiesResponseSchema>
