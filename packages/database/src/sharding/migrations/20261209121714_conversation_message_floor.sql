-- Shard migration: conversation_message_floor
-- Version: 20261209121714
--
-- Adds ConversationMessageFloor and the AFTER INSERT trigger that maintains it.
-- Idempotent. The verification marker is NOT written here: it is written only by
-- the verify step (see CONVERSATION_FLOOR_MARKER_KEY).

CREATE TABLE IF NOT EXISTS "ConversationMessageFloor" (
  "workspaceId" bigint NOT NULL,
  "conversationId" bigint NOT NULL,
  "oldestMessageAt" timestamp(6) with time zone NOT NULL,
  "createdAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
  "updatedAt" timestamp(6) with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "ConversationMessageFloor_pkey" PRIMARY KEY ("workspaceId", "conversationId")
);

-- Keeps ConversationMessageFloor: the oldest Message.createdAt per conversation
-- in this database. The common case (an existing floor at or below the new
-- row) only reads the primary key: no write, no row lock. Floors only go down.
CREATE OR REPLACE FUNCTION conversation_message_floor_on_insert()
RETURNS TRIGGER AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM "ConversationMessageFloor" f
    WHERE f."workspaceId" = NEW."workspaceId"
      AND f."conversationId" = NEW."conversationId"
      AND f."oldestMessageAt" <= NEW."createdAt"
  ) THEN
    INSERT INTO "ConversationMessageFloor" AS f
      ("workspaceId", "conversationId", "oldestMessageAt")
    VALUES (NEW."workspaceId", NEW."conversationId", NEW."createdAt")
    ON CONFLICT ("workspaceId", "conversationId") DO UPDATE
      SET "oldestMessageAt" = EXCLUDED."oldestMessageAt",
          "updatedAt" = now()
      WHERE f."oldestMessageAt" > EXCLUDED."oldestMessageAt";
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Created on the hypertable; TimescaleDB propagates a row trigger to every
-- existing chunk and to chunks created later. Guarded (no DROP + CREATE) so a
-- re-run never leaves a window without the trigger.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = '"Message"'::regclass
      AND tgname = 'Message_conversation_message_floor_trigger'
  ) THEN
    CREATE TRIGGER "Message_conversation_message_floor_trigger"
      AFTER INSERT ON "Message"
      FOR EACH ROW
      EXECUTE FUNCTION conversation_message_floor_on_insert();
  END IF;
END
$$;
