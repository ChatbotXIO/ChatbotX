"use server"

import { integrationWebchatService } from "@chatbotx.io/business"
import { assertCurrentUserCanAccessChatbot } from "@/lib/auth/utils"
import type { ListIntegrationWebchatsRequest } from "../schema/query"

export const listIntegrationWebchats = async (
  input: ListIntegrationWebchatsRequest & { workspaceId: string },
) => {
  await assertCurrentUserCanAccessChatbot(input.workspaceId)

  const { data, pageCount } = await integrationWebchatService.list({
    workspaceId: input.workspaceId,
    page: input.page,
    perPage: input.perPage,
  })

  return {
    data: data.map(({ auth: _auth, ...settings }) => settings),
    pageCount,
  }
}
