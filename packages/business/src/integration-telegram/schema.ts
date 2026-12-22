import {
  createSelectSchema,
  integrationTelegramModel,
} from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import type { z } from "zod"

// `auth` holds the bot token, so only the display fields leave the server.
export const integrationTelegramResource = createSelectSchema(
  integrationTelegramModel,
  {
    id: zodBigintAsString(),
    inboxId: zodBigintAsString(),
  },
).pick({
  id: true,
  name: true,
  inboxId: true,
})

export type IntegrationTelegramResource = z.infer<
  typeof integrationTelegramResource
>
