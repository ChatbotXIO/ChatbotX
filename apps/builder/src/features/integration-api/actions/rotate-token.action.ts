"use server"

import { auditService } from "@chatbotx.io/business/audit"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { generateApiChannelToken } from "@chatbotx.io/business/workspace-api-token/credentials"
import { integrationApiRepository } from "@chatbotx.io/database/repositories"
import { getTranslations } from "next-intl/server"
import {
  type WorkspaceIdAndIdRequestParams,
  workspaceIdAndIdRequestParams,
} from "@/features/common/schema"
import { findIntegrationApiByWorkspaceAndId } from "@/features/integration-api/queries"
import { workspaceActionClient } from "@/lib/safe-action"

const inboxDisconnectedException = async () => {
  const t = await getTranslations()
  return new ChatbotXException(
    t("composer.issues.inboxDisconnected"),
    "inboxDisconnected",
    400,
  )
}

export const rotateApiTokenAction = workspaceActionClient
  .bindArgsSchemas(workspaceIdAndIdRequestParams)
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, id],
    }: {
      bindArgsParsedInputs: WorkspaceIdAndIdRequestParams
    }) => {
      const integration = await findIntegrationApiByWorkspaceAndId({
        id,
        workspaceId,
      })
      if (integration.inbox.status !== "connected") {
        throw await inboxDisconnectedException()
      }

      const { token, tokenHash, tokenPrefix } = await generateApiChannelToken()

      const rotated = await integrationApiRepository.rotateToken({
        id,
        workspaceId,
        tokenHash,
        tokenPrefix,
      })
      if (!rotated) {
        throw await inboxDisconnectedException()
      }

      await auditService.record({
        workspaceId,
        action: "update",
        detail: `rotated the API key (#${id})`,
      })

      return { token }
    },
  )
