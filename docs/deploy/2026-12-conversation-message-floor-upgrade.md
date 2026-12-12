# Conversation message floors — upgrade steps (2026-12)

Who must act: every operator who upgrades past the release that adds
`ConversationMessageFloor` (self-hosted installs included).

What it does: the inbox reads only the part of `Message` that can hold a
conversation's rows. Until the steps below run, the inbox ignores the floors and
reads by time windows: every message still shows, sparse old conversations are
just slower. Skipping the steps never hides a message.

Details, safety notes and troubleshooting: `docs/scaling-messaging.md`,
"Conversation message floor".

## Before you start

- Use a DIRECT Postgres connection (`DATABASE_URL` and every shard URL), not
  PgBouncer in transaction pooling: the scripts hold a session advisory lock.
- Run off-peak. The scripts pause the `Message`/`Attachment` compression jobs
  while they run and re-enable them when they finish.
- Each command acts on the main database and every registered message shard
  (`--shard=<MessageShard id>` limits it to one).

## Steps

1. **Migrate** before deploying the code, off-peak, with `RUN_DB_MIGRATE` unset
   for the deploy (the Docker builder would migrate at start, at peak; the
   migration installs the floor trigger on every chunk):

   ```bash
   pnpm --filter @chatbotx.io/database db:migrate
   pnpm --filter @chatbotx.io/database db:migrate-shards
   ```

2. **Deploy** the builder and the worker.

3. **Repair 1970 messages** (Messenger thread control). Skip `--apply` when the
   dry run reports `matched: 0` for messages and 0 for every ContactInbox column:

   ```bash
   pnpm --filter @chatbotx.io/database db:repair-1970-timestamps            # dry run
   pnpm --filter @chatbotx.io/database db:repair-1970-timestamps -- --apply
   ```

4. **Backfill** the floors of existing conversations. Resumable: after Ctrl-C or
   a lost connection, run the same command again.

   ```bash
   pnpm --filter @chatbotx.io/database db:conversation-floor -- --mode=backfill
   ```

5. **Verify**. On success it writes the marker and the inbox starts using the
   floors; otherwise it prints the counts, writes no marker and exits 1 (run the
   backfill again, then verify).

   ```bash
   pnpm --filter @chatbotx.io/database db:conversation-floor -- --mode=verify
   ```

## Success criteria

- Verify prints `missingFloor=0 floorTooHigh=0 marker=written` for every database.
- On every database:

  ```sql
  SELECT "value" FROM "_shard_meta" WHERE "key" = 'conversationMessageFloorVerifiedAt';  -- one row
  SELECT count(*) FROM "_shard_meta" WHERE "key" = 'compressionJobsPausedByFloorMaintenance';  -- 0
  ```

## If something goes wrong

- A run was killed hard (SIGKILL, power loss): re-enable the compression jobs it
  paused with `db:conversation-floor -- --mode=resume-compression`, then run the
  step again.
- "Another floor maintenance run is active": another run holds the lock, or a
  pooled connection kept it. Wait, or end that session, then run again.
- To stop the inbox from using the floors at any time:
  `db:conversation-floor -- --mode=clear-marker` (reads go back to time windows;
  backfill + verify turn them on again).
- After a database restore, or a bulk load with the trigger disabled: run
  `clear-marker`, then steps 4 and 5 again.
