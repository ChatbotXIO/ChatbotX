import {
  createSelectSchema,
  integrationSmsModel,
} from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import type { z } from "zod"

/** One connected SMS number. `auth` only points at the service row; the Twilio token lives on `IntegrationSmsService` and never leaves the server. */
export const integrationSmsResource = createSelectSchema(integrationSmsModel, {
  id: zodBigintAsString(),
  inboxId: zodBigintAsString(),
  serviceId: zodBigintAsString(),
  workspaceId: zodBigintAsString(),
}).omit({ auth: true })

export type IntegrationSmsResource = z.infer<typeof integrationSmsResource>
