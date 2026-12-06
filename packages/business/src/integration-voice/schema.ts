import {
  createSelectSchema,
  integrationVoiceModel,
} from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import type { z } from "zod"

/** Never expose this resource to a client as-is: `auth` holds the encrypted provider token. */
export const integrationVoiceResource = createSelectSchema(
  integrationVoiceModel,
  {
    id: zodBigintAsString(),
    inboxId: zodBigintAsString(),
    workspaceId: zodBigintAsString(),
  },
)

export type IntegrationVoiceResource = z.infer<typeof integrationVoiceResource>
