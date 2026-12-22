import type { IntegrationClaudeModel } from "@chatbotx.io/database/types"

export type IntegrationClaudeResource = Pick<
  IntegrationClaudeModel,
  "id" | "autoReply"
>
