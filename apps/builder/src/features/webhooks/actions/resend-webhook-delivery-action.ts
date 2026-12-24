"use server"

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { webhookErrors } from "@chatbotx.io/business/webhook/error-table"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { getTranslations } from "next-intl/server"
import { assertSuperAdminPermission } from "@/lib/auth/assert-workspace-super-admin"
import { webhooksActionClient } from "@/lib/safe-action"
import { resendWebhookDelivery } from "../lib/webhook-deliveries"
import { webhookDeliveryPath } from "../schema/delivery"

/** Why a resend was refused, in words for the person who pressed the button (a static key per declared code). */
const resendErrorMessageKeys = {
  [webhookErrors.deliveryInProgress.code]:
    "webhooks.history.resendErrors.webhookDeliveryInProgress",
  [webhookErrors.webhookUnavailable.code]:
    "webhooks.history.resendErrors.webhookUnavailable",
  [webhookErrors.deliveryAlreadyQueued.code]:
    "webhooks.history.resendErrors.webhookDeliveryAlreadyQueued",
  notFound: "webhooks.history.resendErrors.notFound",
} as const

const isResendRefusal = (
  code: string,
): code is keyof typeof resendErrorMessageKeys => code in resendErrorMessageKeys

// Workspace-admin only: a resend sends the stored message content to the webhook's
// current URL, which a member holding only `webhooks` could have just changed.
export const resendWebhookDeliveryAction = webhooksActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(webhookDeliveryPath.pick({ deliveryId: true }))
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, webhookId],
      ctx: { workspaceMemberPermissions },
      parsedInput,
    }) => {
      await assertSuperAdminPermission(workspaceMemberPermissions)
      try {
        return await resendWebhookDelivery({
          workspaceId,
          webhookId,
          delivery: parsedInput.deliveryId,
        })
      } catch (error) {
        if (error instanceof ChatbotXException && isResendRefusal(error.code)) {
          const t = await getTranslations()
          throw new ChatbotXException(
            t(resendErrorMessageKeys[error.code]),
            error.code,
            error.httpStatusCode,
          )
        }
        throw error
      }
    },
  )
