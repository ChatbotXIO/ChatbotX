import { integrationThreadsService } from "@chatbotx.io/business"
import type { IntegrationThreadsModel } from "@chatbotx.io/database/types"

/** What the settings table renders. Rows carry `auth`, so never return them whole. */
export type IntegrationThreadsListItem = Pick<
  IntegrationThreadsModel,
  "id" | "inboxId" | "name" | "tokenRefreshError"
>

export const listIntegrationThreads = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<{ data: IntegrationThreadsListItem[] }> => {
  const { data } = await integrationThreadsService.listByWorkspaceId({
    workspaceId,
  })

  return {
    data: data.map((row) => ({
      id: row.id,
      inboxId: row.inboxId,
      name: row.name,
      tokenRefreshError: row.tokenRefreshError,
    })),
  }
}
