import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  conversionIdempotencyKeyRepository,
  metaCapiEventRepository,
} from "@chatbotx.io/database/repositories"
import type { MetaCapiEventModel } from "@chatbotx.io/database/types"
import type { MetaConversionsChannel } from "./schema"

/**
 * What holds an idempotency key: its working row, or, once that row was pruned,
 * only the replay-key ledger (`row` is null and `originId` names the pruned
 * event, whose history row answers a replay).
 */
export type HeldKey = {
  row: MetaCapiEventModel | null
  originId: string
  requestHash: string | null
}

/**
 * The holders of these source keys, in one or two queries: the working rows, then
 * the ledger for the keys no working row holds (a replay after the prune).
 */
export async function findHeldKeys(
  input: {
    workspaceId: string
    channel: MetaConversionsChannel
    sourceKeys: readonly string[]
  },
  tx?: DatabaseClient,
): Promise<Map<string, HeldKey>> {
  const scope = { workspaceId: input.workspaceId, channel: input.channel }
  const held = new Map<string, HeldKey>()
  for (const row of await metaCapiEventRepository.findBySourceKeys(
    { ...scope, sourceKeys: [...input.sourceKeys] },
    tx,
  )) {
    held.set(row.sourceKey, {
      row,
      originId: row.id,
      requestHash: row.requestHash,
    })
  }
  const missing = input.sourceKeys.filter((key) => !held.has(key))
  for (const key of await conversionIdempotencyKeyRepository.findMany(
    { ...scope, sourceKeys: missing },
    tx,
  )) {
    held.set(key.sourceKey, {
      row: null,
      originId: key.originId,
      requestHash: key.requestHash,
    })
  }

  return held
}
