import { messengerIntegrationService } from "@chatbotx.io/business"
import { findOrFail } from "@chatbotx.io/database/client"
import { integrationMessengerModel } from "@chatbotx.io/database/schema"
import type { IntegrationMessengerModel } from "@chatbotx.io/database/types"

export const findIntegrationMessenger = async (
  input: Partial<Pick<IntegrationMessengerModel, "id" | "workspaceId">>,
): Promise<IntegrationMessengerModel> =>
  findOrFail({ table: integrationMessengerModel, where: input })

/** What the settings table renders. Rows carry `auth`, so never return them whole. */
export type IntegrationMessengerListItem = Pick<
  IntegrationMessengerModel,
  "id" | "inboxId" | "name" | "tokenRefreshError"
>

export const listIntegrationMessengers = async (
  input: Partial<Pick<IntegrationMessengerModel, "id" | "workspaceId">>,
): Promise<{ data: IntegrationMessengerListItem[] }> => {
  const data = await messengerIntegrationService.listByWorkspaceIdOrId(input)

  return {
    data: data.map((row) => ({
      id: row.id,
      inboxId: row.inboxId,
      name: row.name,
      tokenRefreshError: row.tokenRefreshError,
    })),
  }
}
