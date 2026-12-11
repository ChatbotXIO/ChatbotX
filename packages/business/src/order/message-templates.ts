import {
  type OrderMessageField,
  type OrderMessageParamValue,
  type OrderMessageTemplate,
  type OrderMessageTemplates,
  orderMessageTemplatesSchema,
} from "@chatbotx.io/database/partials"
import type { OrderModel } from "@chatbotx.io/database/types"
import type { TemplateParameterValues } from "@chatbotx.io/flow-config"
import {
  ChatJobAction,
  type ChatJobSendWhatsappTemplateToConversation,
  chatQueue,
} from "@chatbotx.io/worker-config"
import { conversationService } from "../conversation/service"
import { ecommerceSettingsService } from "../ecommerce-settings/service"
import { validationException } from "../errors"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"
import { resolveTemplateParams } from "../template-params/service"
import { whatsappMessageTemplateService } from "../whatsapp-message-template/service"
import { assertZnsEntry } from "./zns-order-message"

/** A stand-in for every variable while checking a mapping against its template. */
const SAMPLE_VALUE = "1"

/** The flat `{ key: value }` a template send takes, from an order's details. */
export const fillOrderTemplateValues = (
  params: Record<string, OrderMessageParamValue>,
  values: Record<OrderMessageField, string>,
): TemplateParameterValues =>
  Object.fromEntries(
    Object.entries(params).map(([key, param]) => [
      key,
      "field" in param ? values[param.field] : param.text,
    ]),
  )

const sampleValues = (
  params: Record<string, OrderMessageParamValue>,
): TemplateParameterValues =>
  Object.fromEntries(Object.keys(params).map((key) => [key, SAMPLE_VALUE]))

/** The WhatsApp number of an inbox of the workspace, or a 422 naming the entry. */
const assertWhatsappEntry = async (
  workspaceId: string,
  inboxId: string,
  entry: OrderMessageTemplate,
): Promise<void> => {
  const field = `whatsapp.${inboxId}`
  const inbox = await inboxService.findWithIntegrationWhatsappById({
    id: inboxId,
    workspaceId,
  })
  if (!inbox?.integrationWhatsapp) {
    throw validationException(field, "This inbox is not a WhatsApp number.")
  }
  const template =
    await whatsappMessageTemplateService.findApprovedByIdForIntegration({
      id: entry.templateId,
      integrationWhatsappId: inbox.integrationWhatsapp.id,
      workspaceId,
    })
  if (!template) {
    throw validationException(
      `${field}.templateId`,
      "The template is not an approved template of this WhatsApp number.",
    )
  }
  // Every key must be one of the template's and every required one filled.
  await resolveTemplateParams({
    workspaceId,
    channel: "whatsapp",
    templateId: entry.templateId,
    values: sampleValues(entry.params),
    field: `${field}.params`,
  })
}

/** The confirmation templates of the workspace (`{}` = the confirmation text). */
export const getOrderMessageTemplates = (
  workspaceId: string,
): Promise<OrderMessageTemplates> =>
  ecommerceSettingsService.getOrderMessageTemplates(workspaceId)

/**
 * Replaces the confirmation templates. Each WhatsApp entry must name an
 * approved template of that inbox's number, and its variables the template's
 * own keys (`whatsappTemplates.get` lists them); each Zalo entry an approved
 * ZNS template of that Official Account with its parameter names
 * (`zaloChannels.getZnsTemplate`), while the platform's ZNS switch is on.
 * Anything else is a 422 naming the entry (403 `featureDisabled` for ZNS
 * when the switch is off).
 */
export const updateOrderMessageTemplates = async (
  workspaceId: string,
  input: OrderMessageTemplates,
): Promise<OrderMessageTemplates> => {
  const parsed = orderMessageTemplatesSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw validationException(
      issue?.path.join(".") || "templates",
      issue?.message ?? "Invalid order message templates",
    )
  }
  const templates = parsed.data
  for (const [inboxId, entry] of Object.entries(templates.whatsapp ?? {})) {
    await assertWhatsappEntry(workspaceId, inboxId, entry)
  }
  for (const [inboxId, entry] of Object.entries(templates.zaloZns ?? {})) {
    await assertZnsEntry(workspaceId, inboxId, entry)
  }
  await ecommerceSettingsService.setOrderMessageTemplates(
    workspaceId,
    templates,
  )
  return templates
}

/**
 * Queues the confirmation as the approved WhatsApp template chosen for the
 * order's number: unlike the text, a template reaches the customer outside the
 * 24-hour window. `false` when the number has no template, or its template
 * no longer matches (the caller then sends the text): never throws.
 */
export const sendWhatsappOrderTemplate = async (input: {
  order: OrderModel
  templates: OrderMessageTemplates
  values: Record<OrderMessageField, string>
}): Promise<boolean> => {
  const { order, templates, values } = input
  if (!(order.contactId && order.inboxId)) {
    return false
  }
  const entry = templates.whatsapp?.[order.inboxId]
  if (!entry) {
    return false
  }
  try {
    const templateData = await resolveTemplateParams({
      workspaceId: order.workspaceId,
      channel: "whatsapp",
      templateId: entry.templateId,
      values: fillOrderTemplateValues(entry.params, values),
      field: `whatsapp.${order.inboxId}.params`,
    })
    const { conversation, contactInbox } =
      await conversationService.resolveContactInboxForSend({
        workspaceId: order.workspaceId,
        contactId: order.contactId,
        inboxId: order.inboxId,
      })
    await enqueueWhatsappTemplateToConversation({
      conversation,
      contactInbox,
      templateId: entry.templateId,
      templateData,
      // A system notification: a failed one is removed and logged, not kept.
      sendFrom: "api",
    })
    return true
  } catch (err) {
    logger.warn(
      { err, orderId: order.id, workspaceId: order.workspaceId },
      "[order] could not send the WhatsApp confirmation template",
    )
    return false
  }
}

/**
 * Queues one approved WhatsApp template into one conversation. The worker
 * checks the template is approved and belongs to the inbox's number, and the
 * send bypasses the 24-hour window. Shared by the order confirmation (an
 * automation: no member) and `messages.sendWhatsappTemplate`.
 */
export const enqueueWhatsappTemplateToConversation = async (
  data: ChatJobSendWhatsappTemplateToConversation["data"],
): Promise<void> => {
  await chatQueue.add(ChatJobAction.sendWhatsappTemplateToConversation, {
    type: ChatJobAction.sendWhatsappTemplateToConversation,
    data,
  })
}
