import { instagramIntegrationService } from "@chatbotx.io/business"
import { findOrFail } from "@chatbotx.io/database/client"
import { integrationInstagramModel } from "@chatbotx.io/database/schema"
import type { IntegrationInstagramModel } from "@chatbotx.io/database/types"

export const findIntegrationInstagram = async (where: {
  workspaceId: string
  id: string
}): Promise<IntegrationInstagramModel> =>
  findOrFail({
    table: integrationInstagramModel,
    where,
  })

/** What the settings table renders. Rows carry `auth`, so never return them whole. */
export type IntegrationInstagramListItem = Pick<
  IntegrationInstagramModel,
  "id" | "inboxId" | "name" | "tokenRefreshError"
>

export const listIntegrationInstagrams = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<{ data: IntegrationInstagramListItem[] }> => {
  const data = await instagramIntegrationService.listByWorkspaceId(workspaceId)

  return {
    data: data.map((row) => ({
      id: row.id,
      inboxId: row.inboxId,
      name: row.name,
      tokenRefreshError: row.tokenRefreshError,
    })),
  }
}
