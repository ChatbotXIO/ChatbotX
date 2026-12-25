import { messengerIntegrationService } from "@chatbotx.io/business"
import { findOrFail } from "@chatbotx.io/database/client"
import {
  MESSENGER_CONNECTED_WITH_BY_LOGIN_TYPE,
  type MessengerConnectedWith,
} from "@chatbotx.io/database/partials"
import { integrationMessengerModel } from "@chatbotx.io/database/schema"
import type { IntegrationMessengerModel } from "@chatbotx.io/database/types"
import {
  loginTypeOf,
  type MessengerAuthValue,
} from "@chatbotx.io/integration-messenger"

export const findIntegrationMessenger = async (
  input: Partial<Pick<IntegrationMessengerModel, "id" | "workspaceId">>,
): Promise<IntegrationMessengerModel> =>
  findOrFail({ table: integrationMessengerModel, where: input })

/** What the settings table renders. Rows carry `auth`, so never return them whole. */
export type IntegrationMessengerListItem = Pick<
  IntegrationMessengerModel,
  "id" | "inboxId" | "name" | "tokenRefreshError"
> & {
  /** How the Page was connected: decides Reconnect, Update token or Switch to System User. */
  connectedWith: MessengerConnectedWith
  /** The Meta app the Page's token belongs to: picks the own app's webhook values to show. */
  appId: string
}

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
      connectedWith:
        MESSENGER_CONNECTED_WITH_BY_LOGIN_TYPE[
          loginTypeOf(row.auth as MessengerAuthValue)
        ],
      appId: (row.auth as MessengerAuthValue).clientId,
    })),
  }
}
