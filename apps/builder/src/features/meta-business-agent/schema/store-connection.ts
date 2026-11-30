import { STORE_CONNECTION_STATUSES } from "@chatbotx.io/business/meta-business-agent/schema"
import { externalAgentConnectorErrorCodes } from "@chatbotx.io/database/partials"
import { z } from "zod"

export const storeConnectionStatusSchema = z.enum(STORE_CONNECTION_STATUSES)

export const storeConnectionResource = z.object({
  status: storeConnectionStatusSchema.describe(
    "State of the connection that lets the agent look up the store's products.",
  ),
  connectedAt: z.coerce.date().nullable(),
  tokenPrefix: z
    .string()
    .nullable()
    .describe(
      "First characters of the access token issued to Meta, to tell tokens apart.",
    ),
  errorCode: externalAgentConnectorErrorCodes
    .nullable()
    .describe(
      "Why the last connect attempt failed; `null` unless `status` is `failed`.",
    ),
})
