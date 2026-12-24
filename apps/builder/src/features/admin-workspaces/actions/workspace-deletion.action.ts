"use server"

import { workspaceRemovalService } from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { getTranslations } from "next-intl/server"
import { workspaceIdrequestParams } from "@/features/common/schema"
import { superAdminActionClient } from "@/lib/safe-action"

async function withTranslatedErrors<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (!(err instanceof ChatbotXException)) {
      throw err
    }
    const t = await getTranslations()
    if (err.code === "workspaceDeletionStarted") {
      throw new ChatbotXException(
        t("workspace.deletion.alreadyStarted"),
        err.code,
        err.httpStatusCode,
      )
    }
    if (err.code === "workspaceOwnerDeletionPending") {
      throw new ChatbotXException(
        t("platformAdmin.workspaces.ownerDeletionPending"),
        err.code,
        err.httpStatusCode,
      )
    }
    throw err
  }
}

export const scheduleAdminWorkspaceDeletionAction = superAdminActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(async ({ bindArgsParsedInputs: [workspaceId], ctx }) => {
    await withTranslatedErrors(() =>
      workspaceRemovalService.scheduleAsPlatformAdmin({
        actorId: ctx.user.id,
        workspaceId,
      }),
    )
  })

export const cancelAdminWorkspaceDeletionAction = superAdminActionClient
  .bindArgsSchemas(workspaceIdrequestParams)
  .action(async ({ bindArgsParsedInputs: [workspaceId], ctx }) => {
    await withTranslatedErrors(() =>
      workspaceRemovalService.cancelAsPlatformAdmin({
        actorId: ctx.user.id,
        workspaceId,
      }),
    )
  })
