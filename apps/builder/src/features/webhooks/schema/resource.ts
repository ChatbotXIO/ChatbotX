import { createSelectSchema, webhookModel } from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import z from "zod"

export const webhookIdSchema = zodBigintAsString().describe(
  "Webhook id. Get it from `webhooks.list`.",
)

// Explicit `.pick()` so a future column added to `Webhook` (e.g. secret
// signing material) never silently enters the public contract.
export const publicWebhookResource = createSelectSchema(webhookModel, {
  id: z.string(),
  workspaceId: z.string(),
  folderId: z.string().nullable(),
}).pick({
  id: true,
  folderId: true,
  name: true,
  url: true,
  active: true,
  pausedUntil: true,
  disabledAt: true,
  disabledReason: true,
  createdAt: true,
  updatedAt: true,
})

// `webhooks.create` answered with the whole row before, `workspaceId` included,
// and the public-spec guard allow-lists exactly that operation. Reads
// (`list`, `get`) never carried it, so it stays off the shared resource.
export const createdWebhookResource = publicWebhookResource.extend({
  workspaceId: z.string(),
})
