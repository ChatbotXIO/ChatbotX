import type { IntegrationDeepseekModel } from "@chatbotx.io/database/types"

export type IntegrationDeepseekResource = Pick<
  IntegrationDeepseekModel,
  "id" | "autoReply"
>
