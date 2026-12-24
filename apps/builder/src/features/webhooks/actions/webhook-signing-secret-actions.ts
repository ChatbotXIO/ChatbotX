"use server"

import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  SigningSecretGraceActiveError,
  webhookSigningSecretService,
} from "@chatbotx.io/business/webhook/signing-secret"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { getFormatter, getTranslations } from "next-intl/server"
import { assertSuperAdminPermission } from "@/lib/auth/assert-workspace-super-admin"
import { webhooksActionClient } from "@/lib/safe-action"

const bindArgs = [zodBigintAsString(), zodBigintAsString()] as const

// The signing secret is workspace-admin only: holding the `webhooks`
// permission lets a member edit webhooks, not read or replace the secret.
export const revealWebhookSigningSecretAction = webhooksActionClient
  .bindArgsSchemas(bindArgs)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, webhookId],
      ctx: { workspaceMemberPermissions },
    }) => {
      await assertSuperAdminPermission(workspaceMemberPermissions)
      return {
        signingSecret: await webhookSigningSecretService.reveal({
          workspaceId,
          webhookId,
        }),
      }
    },
  )

export const rotateWebhookSigningSecretAction = webhooksActionClient
  .bindArgsSchemas(bindArgs)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, webhookId],
      ctx: { workspaceMemberPermissions },
    }) => {
      await assertSuperAdminPermission(workspaceMemberPermissions)
      try {
        return {
          signingSecret: await webhookSigningSecretService.rotate({
            workspaceId,
            webhookId,
          }),
        }
      } catch (error) {
        if (!(error instanceof SigningSecretGraceActiveError)) {
          throw error
        }
        const [t, format] = await Promise.all([
          getTranslations(),
          getFormatter(),
        ])
        throw new ChatbotXException(
          t("webhooks.security.rotateGraceActive", {
            date: format.dateTime(error.rotatableAt, {
              dateStyle: "medium",
              timeStyle: "short",
            }),
          }),
          error.code,
          error.httpStatusCode,
        )
      }
    },
  )
