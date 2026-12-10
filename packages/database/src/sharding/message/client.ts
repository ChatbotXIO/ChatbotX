import { defineRelations } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import type { Pool, PoolClient } from "pg"
import { attachmentModel, messageModel } from "./shard-schema"

const messageShardSchema = {
  messageModel,
  attachmentModel,
}

const messageShardRelations = defineRelations(messageShardSchema)

/** The Pool-based client every repository and the connection manager use. */
export type MessageShardDatabaseClient = ReturnType<
  typeof createMessageShardClient<Pool>
>

/** A pool, or one connection checked out of it (a script that must stay on a single session). */
export function createMessageShardClient<Client extends Pool | PoolClient>(
  client: Client,
) {
  return drizzle({
    client,
    relations: messageShardRelations,
    logger: process.env.NODE_ENV !== "production",
  })
}
