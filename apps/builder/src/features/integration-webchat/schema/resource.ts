import {
  createSelectSchema,
  integrationWebchatModel,
} from "@chatbotx.io/database/schema"
import type { IntegrationWebchatModel } from "@chatbotx.io/database/types"
import { zodBigintAsString } from "@chatbotx.io/utils"
import type { z } from "zod"

export const integrationWebchatResource = createSelectSchema(
  integrationWebchatModel,
  {
    id: zodBigintAsString(),
    inboxId: zodBigintAsString(),
  },
).pick({
  id: true,
  name: true,
})
export type IntegrationWebchatResource = z.infer<
  typeof integrationWebchatResource
>

/** What the settings screens receive: the row without its credentials. */
export type IntegrationWebchatSettings = Omit<
  IntegrationWebchatModel,
  "auth"
> & {
  auth?: never
}
