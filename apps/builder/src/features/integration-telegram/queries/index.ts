import { telegramIntegrationService } from "@chatbotx.io/business"
import type { IntegrationTelegramModel } from "@chatbotx.io/database/types"

/** What the settings table renders. Rows carry `auth`, so never return them whole. */
export type IntegrationTelegramListItem = Pick<
  IntegrationTelegramModel,
  "id" | "inboxId" | "name"
>

export const listIntegrationTelegrams = async ({
  where,
}: {
  where: Partial<Pick<IntegrationTelegramModel, "workspaceId">>
}): Promise<{ data: IntegrationTelegramListItem[] }> => {
  const data = await telegramIntegrationService.listByWorkspace(where)

  return {
    data: data.map((row) => ({
      id: row.id,
      inboxId: row.inboxId,
      name: row.name,
    })),
  }
}

/** Internal lookup by botId — no auth check, for use in webhook handler only */
export const findIntegrationTelegramByBotId = async ({
  botId,
}: {
  botId: string
}): Promise<IntegrationTelegramModel | null> =>
  await telegramIntegrationService.findByBotId(botId)
