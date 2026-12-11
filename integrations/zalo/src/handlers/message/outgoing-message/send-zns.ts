import type { OutgoingMessage } from "@chatbotx.io/sdk"
import { z } from "zod"
import { sendZnsMessage } from "../../../api/zns"
import { logger } from "../../../lib/logger"
import type { ZaloAuthValue } from "../../../schema/definition"

/**
 * A ZNS template the message is sent as, carried in
 * `contentAttributes.znsTemplate` (an order confirmation: the business
 * package's `buildZnsOrderAttributes`). The message text is the inbox copy and
 * what the customer gets when ZNS refuses the send.
 */
const znsTemplateSchema = z.object({
  phone: z.string().regex(/^\d{8,15}$/),
  templateId: z.string().regex(/^\d+$/),
  templateData: z.record(z.string(), z.string()),
  trackingId: z.string().min(1).max(48),
})

export type ZnsTemplateAttributes = z.infer<typeof znsTemplateSchema>

export const readZnsTemplate = (
  message: Pick<OutgoingMessage, "contentAttributes">,
): ZnsTemplateAttributes | null => {
  const parsed = znsTemplateSchema.safeParse(
    (message.contentAttributes as Record<string, unknown> | null | undefined)
      ?.znsTemplate,
  )
  return parsed.success ? parsed.data : null
}

/**
 * Sends the message as its ZNS template. `null` when Zalo refused it (no ZNS
 * permission, the template is not approved, the wallet is empty, the phone has
 * no Zalo account...): the caller then sends the text as a normal message.
 */
export const trySendZns = async (
  auth: ZaloAuthValue,
  zns: ZnsTemplateAttributes,
): Promise<{ msgId: string | null } | null> => {
  try {
    return await sendZnsMessage(auth, zns)
  } catch (error) {
    logger.warn(
      { err: error, templateId: zns.templateId, trackingId: zns.trackingId },
      "ZNS send refused; sending the text instead",
    )
    return null
  }
}
