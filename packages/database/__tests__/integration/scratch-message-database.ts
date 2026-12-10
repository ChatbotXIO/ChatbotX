import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import { Pool } from "pg"
import {
  createMessageShardClient,
  type MessageShardDatabaseClient,
} from "../../src/sharding/message/client"
import {
  CONVERSATION_FLOOR_MARKER_KEY,
  CONVERSATION_FLOOR_TRIGGER_NAME,
  CONVERSATION_FLOOR_VERSION,
} from "../../src/sharding/message/repository/timeline-reader/conversation-floor-plan"
import { realDatabaseUrl } from "./database-url"

const SHARD_MIGRATIONS_DIR = join(
  import.meta.dirname,
  "../../src/sharding/migrations",
)

/**
 * The shard init script schedules a compression policy that starts right after
 * the database exists and compresses every chunk older than 30 days (the 1970
 * and year-old chunks tests write). That background job races with the test's
 * own statements (deadlocks, "chunk status" errors). Tests that want compressed
 * chunks call `compress_chunk` themselves, so no policy is kept.
 */
export const removeCompressionPolicies = async (pool: Pool): Promise<void> => {
  await pool.query(
    `SELECT remove_compression_policy('"Message"', if_exists => true),
            remove_compression_policy('"Attachment"', if_exists => true)`,
  )
}

export interface ScratchMessageDatabase {
  client: MessageShardDatabaseClient
  drop: () => Promise<void>
  pool: Pool
}

/**
 * A scratch TimescaleDB database next to `DATABASE_URL`, built from every shard
 * migration in order (what a real message shard runs). The configured database
 * is never touched; `drop` removes the scratch one.
 */
export const createScratchMessageDatabase = async (
  prefix: string,
): Promise<ScratchMessageDatabase> => {
  const base = realDatabaseUrl() ?? ""
  const name = `${prefix}_${createId().slice(-8)}`
  const admin = new Pool({ connectionString: base })
  await admin.query(`CREATE DATABASE "${name}"`)
  const url = new URL(base)
  url.pathname = `/${name}`
  const pool = new Pool({ connectionString: url.toString() })
  for (const file of readdirSync(SHARD_MIGRATIONS_DIR)
    .filter((entry) => entry.endsWith(".sql"))
    .sort()) {
    await pool.query(readFileSync(join(SHARD_MIGRATIONS_DIR, file), "utf8"))
  }
  await removeCompressionPolicies(pool)
  return {
    client: createMessageShardClient(pool),
    drop: async () => {
      await pool.end()
      await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      await admin.end()
    },
    pool,
  }
}

let nextMessageId = 1_000_000

export interface SeedMessage {
  at: string
  contactInboxId?: string
  contentAttributes?: Record<string, unknown>
  conversationId: string
  /** Explicit id (a snowflake made with `minIdAtOrAfter` carries its write time). */
  id?: string
  messageType?: "activity" | "incoming"
  senderType?: "contact" | "system"
  sourceId?: string
  workspaceId: string
}

/** Inserts one message (the floor trigger fires). Returns its id. */
export const insertMessage = async (
  executor: Pick<MessageShardDatabaseClient, "execute">,
  message: SeedMessage,
): Promise<string> => {
  const id = message.id ?? String(nextMessageId++)
  await executor.execute(sql`
    INSERT INTO "Message"
      ("id", "createdAt", "conversationId", "contactInboxId", "workspaceId",
       "messageType", "contentType", "senderType", "type", "sourceId", "contentAttributes")
    VALUES (${id}::bigint, ${message.at}::timestamptz, ${message.conversationId}::bigint,
            ${message.contactInboxId ?? message.conversationId}::bigint, ${message.workspaceId}::bigint,
            ${message.messageType ?? "incoming"}::"messageType", 'text',
            ${message.senderType ?? "contact"}::"senderType", 'message',
            ${message.sourceId ?? null},
            ${message.contentAttributes ? JSON.stringify(message.contentAttributes) : null}::jsonb)
  `)
  return id
}

export const floorOf = async (
  client: MessageShardDatabaseClient,
  workspaceId: string,
  conversationId: string,
): Promise<string | null> => {
  const result = await client.execute<{ at: string }>(sql`
    SELECT to_char("oldestMessageAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
    FROM "ConversationMessageFloor"
    WHERE "workspaceId" = ${workspaceId}::bigint AND "conversationId" = ${conversationId}::bigint
  `)
  return result.rows[0]?.at ?? null
}

/**
 * Scratch-only failure injection: BEFORE DELETE on Message and BEFORE INSERT on
 * ConversationMessageFloor raise SQLSTATE 40P01 (deadlock) for the calls
 * `skip + 1 .. skip + failures` counted by a SEQUENCE (not rolled back with the
 * transaction), so the failure is deterministic and survives retries. With
 * `failures = 0` (the default) the triggers do nothing.
 */
export const installFailureInjection = async (pool: Pool): Promise<void> => {
  await pool.query(`
    CREATE SEQUENCE IF NOT EXISTS inject_seq;
    CREATE TABLE IF NOT EXISTS inject_cfg (skip integer NOT NULL, failures integer NOT NULL);
    INSERT INTO inject_cfg SELECT 0, 0 WHERE NOT EXISTS (SELECT 1 FROM inject_cfg);
    CREATE OR REPLACE FUNCTION inject_deadlock() RETURNS trigger AS $$
    DECLARE n bigint; c inject_cfg;
    BEGIN
      n := nextval('inject_seq');
      SELECT * INTO c FROM inject_cfg LIMIT 1;
      IF n > c.skip AND n <= c.skip + c.failures THEN
        RAISE EXCEPTION 'injected deadlock' USING ERRCODE = '40P01';
      END IF;
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END $$ LANGUAGE plpgsql;
    CREATE TRIGGER inject_message_delete BEFORE DELETE ON "Message"
      FOR EACH ROW EXECUTE FUNCTION inject_deadlock();
    CREATE TRIGGER inject_floor_insert BEFORE INSERT ON "ConversationMessageFloor"
      FOR EACH ROW EXECUTE FUNCTION inject_deadlock();
  `)
}

export const setFailureInjection = async (
  client: MessageShardDatabaseClient,
  config: { failures: number; skip: number },
): Promise<void> => {
  await client.execute(sql`SELECT setval('inject_seq', 1, false)`)
  await client.execute(
    sql`UPDATE inject_cfg SET skip = ${config.skip}, failures = ${config.failures}`,
  )
}

/** Writes the floor trust marker for the CURRENT parent trigger row (`<version>:<xmin>`), like a passing verify. */
export const writeFloorMarker = (client: {
  execute: (query: ReturnType<typeof sql>) => PromiseLike<unknown>
}): PromiseLike<unknown> =>
  client.execute(sql`
    INSERT INTO "_shard_meta" ("key", "value")
    SELECT ${CONVERSATION_FLOOR_MARKER_KEY}, ${`${CONVERSATION_FLOOR_VERSION}:`}::text || t.xmin::text
    FROM pg_trigger t
    WHERE t.tgrelid = '"Message"'::regclass AND t.tgname = ${CONVERSATION_FLOOR_TRIGGER_NAME}
    ON CONFLICT ("key") DO UPDATE SET "value" = EXCLUDED."value"`)
