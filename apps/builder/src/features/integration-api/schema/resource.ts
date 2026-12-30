import {
  createSelectSchema,
  integrationApiModel,
} from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const apiResource = createSelectSchema(integrationApiModel, {
  id: zodBigintAsString(),
  inboxId: zodBigintAsString(),
  workspaceId: zodBigintAsString(),
})
  .pick({
    id: true,
    inboxId: true,
    name: true,
    tokenPrefix: true,
    callbackUrl: true,
    enabled: true,
    createdAt: true,
  })
  .extend({ connected: z.boolean() })
export type ApiResource = z.infer<typeof apiResource>
