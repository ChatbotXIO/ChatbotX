import type { IntegrationGeminiModel } from "@chatbotx.io/database/types"

export type IntegrationGeminiResource = Pick<
  IntegrationGeminiModel,
  "id" | "autoReply"
>
