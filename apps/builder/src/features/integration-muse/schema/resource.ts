import type { IntegrationMuseModel } from "@chatbotx.io/database/types"

export type IntegrationMuseResource = Pick<
  IntegrationMuseModel,
  "id" | "autoReply"
>
