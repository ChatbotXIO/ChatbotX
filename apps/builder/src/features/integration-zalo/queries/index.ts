import {
  type IntegrationZaloResource,
  zaloIntegrationService,
} from "@chatbotx.io/business"
import type { IntegrationZaloModel } from "@chatbotx.io/database/types"
import { assertCurrentUserCanAccessChatbot } from "@/lib/auth/utils"

export const findIntegrationZalo = async ({
  workspaceId,
}: {
  workspaceId: string
}): Promise<IntegrationZaloResource | null> => {
  await assertCurrentUserCanAccessChatbot(workspaceId)

  return (await zaloIntegrationService.findByWorkspaceId(workspaceId)) ?? null
}

/** What the settings table renders. Rows carry `auth`, so never return them whole. */
export type IntegrationZaloListItem = Pick<
  IntegrationZaloModel,
  "id" | "inboxId" | "name" | "tokenRefreshError"
>

export const listIntegrationZalo = async ({
  where,
}: {
  where: Partial<Pick<IntegrationZaloModel, "workspaceId" | "id">>
}): Promise<{ data: IntegrationZaloListItem[] }> => {
  const data = await zaloIntegrationService.listByWorkspace(where)

  return {
    data: data.map((row) => ({
      id: row.id,
      inboxId: row.inboxId,
      name: row.name,
      tokenRefreshError: row.tokenRefreshError,
    })),
  }
}
