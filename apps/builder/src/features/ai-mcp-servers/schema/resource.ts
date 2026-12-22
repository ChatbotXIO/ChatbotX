import { aiMcpServerAuth } from "@chatbotx.io/database/partials"
import {
  aiMCPServerModel,
  createSelectSchema,
} from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const aiMcpServerResource = createSelectSchema(aiMCPServerModel, {
  id: zodBigintAsString(),
  workspaceId: zodBigintAsString(),
}).extend({
  auth: aiMcpServerAuth,
  availableTools: z.record(z.string(), z.any()),
})

/** What the builder receives: how auth is configured, never the secrets. */
export const redactedAIMcpServerResource = aiMcpServerResource.extend({
  auth: z.discriminatedUnion("type", [
    z.object({ type: z.literal("none") }),
    z.object({ type: z.literal("token") }),
    z.object({
      type: z.literal("header"),
      headers: z.array(z.object({ header: z.string() })),
    }),
  ]),
})
export type AIMcpServerResource = z.infer<typeof redactedAIMcpServerResource>
