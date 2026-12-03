import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { getTableColumns } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { contactInboxModel } from "../src/schema/contact-inbox"
import { integrationWhatsappModel } from "../src/schema/integration-whatsapp"

describe("ContactInbox thread recovery and reply watch columns", () => {
  const columns = getTableColumns(contactInboxModel)

  test.each([
    "threadOwnerRoleSource",
    "threadOwnerRoleObservedAt",
    "threadRecovery",
    "aiReplyWatchSince",
    "aiReplyWatchMessageId",
    "aiReplyWatchGeneration",
    "aiReplyWatchOutcome",
  ] as const)("%s is nullable without a default, so adding it is metadata-only", (name) => {
    expect(columns[name].notNull).toBe(false)
    expect(columns[name].hasDefault).toBe(false)
    expect(columns[name].name).toBe(name)
  })

  test("IntegrationWhatsapp.autoTakeSuspendedAt is a nullable timestamp without a default", () => {
    const column = getTableColumns(integrationWhatsappModel).autoTakeSuspendedAt
    expect(column.notNull).toBe(false)
    expect(column.hasDefault).toBe(false)
  })
})

describe("reply watch partial index migration", () => {
  const drizzleDirectory = join(import.meta.dirname, "../drizzle")
  const folder = readdirSync(drizzleDirectory).find((entry) =>
    entry.endsWith("_contact_inbox_ai_reply_watch_index"),
  )

  test("is built CONCURRENTLY, partially, and alone in its migration, with the sweep index", () => {
    const sql = readFileSync(
      join(drizzleDirectory, folder as string, "migration.sql"),
      "utf8",
    )
    const statements = sql
      .split("\n")
      .filter((line) => !line.startsWith("--") && line.trim() !== "")

    expect(statements).toEqual([
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContactInbox_inboxId_aiReplyWatchOutcome_idx" ON "ContactInbox" ("inboxId","aiReplyWatchOutcome") WHERE "aiReplyWatchOutcome" IS NOT NULL;--> statement-breakpoint',
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContactInbox_aiReplyWatchOutcome_since_id_idx" ON "ContactInbox" ("aiReplyWatchOutcome","aiReplyWatchSince","id") WHERE "aiReplyWatchOutcome" IS NOT NULL;',
    ])
  })
})
