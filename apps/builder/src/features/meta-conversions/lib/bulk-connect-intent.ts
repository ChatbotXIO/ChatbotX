import { createHash } from "node:crypto"
import { distributedStore } from "@chatbotx.io/redis"
import { z } from "zod"
import {
  BULK_CONNECT_MAX_INTEGRATIONS,
  CAPI_OAUTH_CHANNELS,
} from "./capi-connect-result"

/** Same lifetime as the OAuth nonce cookie, so an intent never outlives the round trip it belongs to. */
const BULK_CONNECT_INTENT_TTL_SECONDS = 10 * 60

const bulkConnectIntentSchema = z.object({
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
  channel: z.enum(CAPI_OAUTH_CHANNELS),
  integrationIds: z
    .array(z.string().min(1))
    .min(1)
    .max(BULK_CONNECT_MAX_INTEGRATIONS),
  createdAt: z.number().int(),
})

/** What a super admin chose to connect with one Facebook confirmation. Never holds a token. */
export type BulkConnectIntent = z.infer<typeof bulkConnectIntentSchema>

/** Keyed by the hash of the cookie nonce: the raw nonce never reaches Redis, and the ids never reach a URL. */
const intentKey = (nonce: string): string =>
  `meta-capi-bulk-intent:${createHash("sha256").update(nonce).digest("hex")}`

export const bulkConnectIntentStore = {
  async put(
    nonce: string,
    intent: Omit<BulkConnectIntent, "createdAt">,
  ): Promise<void> {
    await distributedStore.put(
      intentKey(nonce),
      bulkConnectIntentSchema.parse({ ...intent, createdAt: Date.now() }),
      BULK_CONNECT_INTENT_TTL_SECONDS,
    )
  },

  /** Reads and deletes in one step, so a replayed callback finds nothing. `null` when missing or malformed. */
  async take(nonce: string): Promise<BulkConnectIntent | null> {
    const stored = await distributedStore.take<unknown>(intentKey(nonce))
    const parsed = bulkConnectIntentSchema.safeParse(stored)
    return parsed.success ? parsed.data : null
  },
}
