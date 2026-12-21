import type { IntegrationOpenrouterModel } from "@chatbotx.io/database/types"

export type IntegrationOpenrouterResource = Pick<
  IntegrationOpenrouterModel,
  "id" | "autoReply"
>
