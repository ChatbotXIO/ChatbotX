"use server"

import { ChatbotXException } from "@chatbotx.io/business/errors"
import { integrationApiService } from "@chatbotx.io/business/integration-api/service"
import { getTranslations } from "next-intl/server"
import {
  type WorkspaceIdAndIdRequestParams,
  workspaceIdAndIdRequestParams,
} from "@/features/common/schema"
import { workspaceActionClient } from "@/lib/safe-action"

export const rotateApiTokenAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, id],
    }: {
      bindArgsParsedInputs: WorkspaceIdAndIdRequestParams
    }) => {
      try {
        return await integrationApiService.rotateToken({ id, workspaceId })
      } catch (error) {
        // The settings card shows `serverError` as is: say it in the member's language.
        if (
          error instanceof ChatbotXException &&
          error.code === "inboxDisconnected"
        ) {
          const t = await getTranslations()
          throw new ChatbotXException(
            t("composer.issues.inboxDisconnected"),
            error.code,
            error.httpStatusCode,
          )
        }
        throw error
      }
    },
  )
