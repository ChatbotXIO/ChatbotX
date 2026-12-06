// @vitest-environment node

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

/**
 * Pins the CHECKs and the unique index added for Conversions: every valid and
 * invalid `MetaCapiEvent` source / contact inbox / import combination, the
 * `Import` inbox rule and its one-active-import-per-inbox index, and the
 * `AdsConversionRule` value rules. Needs the Conversions migrations applied;
 * run with `pnpm --filter @chatbotx.io/database test:db`.
 */

const databaseUrl = realDatabaseUrl()
const CHECK_VIOLATION = "23514"
const UNIQUE_VIOLATION = "23505"

// A failed statement aborts the surrounding transaction, so each expected
// violation runs in its own savepoint.
const violation = async (
  tx: DatabaseClient,
  fn: (inner: DatabaseClient) => Promise<unknown>,
): Promise<string | undefined> => {
  try {
    await tx.transaction(async (inner) => {
      await fn(inner)
    })
    return
  } catch (error) {
    return error instanceof Error && "cause" in error
      ? (error.cause as { code?: string }).code
      : undefined
  }
}

const seed = async (tx: DatabaseClient) => {
  const suffix = `${Date.now()}-${Math.random()}`
  const { workspaceId } = await seedOwnerWorkspace(tx, {
    prefix: "conversion-schema",
    suffix,
  })
  const [contact] = await tx
    .insert(schema.contactModel)
    .values({ workspaceId })
    .returning({ id: schema.contactModel.id })
  const [inbox] = await tx
    .insert(schema.inboxModel)
    .values({
      name: "conversion-schema",
      channel: "webchat",
      sourceId: `conversion-schema-${suffix}`,
      workspaceId,
    })
    .returning({ id: schema.inboxModel.id })
  const [contactInbox] = await tx
    .insert(schema.contactInboxModel)
    .values({
      inboxId: inbox.id,
      originalContactId: contact.id,
      contactId: contact.id,
      channel: "webchat",
      source: "webchat",
      sourceId: `conversion-schema-${suffix}`,
    })
    .returning({ id: schema.contactInboxModel.id })
  const [file] = await tx
    .insert(schema.fileModel)
    .values({
      contextType: "generic",
      fileName: "events.csv",
      mimeType: "text/csv",
      path: `conversion-schema/${suffix}.csv`,
      subType: "conversionEvents",
      workspaceId,
    })
    .returning({ id: schema.fileModel.id })
  return {
    workspaceId,
    inboxId: inbox.id,
    contactInboxId: contactInbox.id,
    fileId: file.id,
  }
}

type Seed = Awaited<ReturnType<typeof seed>>

const HASH = "a".repeat(64)

const importMeta = {
  columnMap: {},
  allowDuplicates: false,
} as const

const insertImport = (
  tx: DatabaseClient,
  ref: Seed,
  overrides: Partial<typeof schema.importModel.$inferInsert> = {},
) =>
  tx
    .insert(schema.importModel)
    .values({
      workspaceId: ref.workspaceId,
      inboxId: ref.inboxId,
      fileId: ref.fileId,
      type: "conversionEvents",
      format: "csv",
      status: "pending",
      meta: importMeta,
      ...overrides,
    })
    .returning({ id: schema.importModel.id })

let sequence = 0
const insertEvent = (
  tx: DatabaseClient,
  ref: Seed,
  overrides: Partial<typeof schema.metaCapiEventModel.$inferInsert>,
) => {
  sequence += 1
  return tx.insert(schema.metaCapiEventModel).values({
    workspaceId: ref.workspaceId,
    channel: "messenger",
    integrationId: "1",
    contactInboxId: ref.contactInboxId,
    eventName: "Purchase",
    source: "manual",
    sourceKey: `schema-check-${Date.now()}-${sequence}`,
    occurredAt: new Date("2026-11-29T00:00:00Z"),
    ...overrides,
  })
}

describe.skipIf(!databaseUrl)("Conversions schema constraints", () => {
  let client: Client
  let db: DatabaseClient

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl ?? undefined })
    await client.connect()
    db = drizzle({ client, schema, relations })
  })

  afterAll(async () => {
    await client.end()
  })

  const offline = {
    source: "offline",
    contactInboxId: null,
    actionSource: "physical_store",
    userData: { em: [HASH] },
  } as const

  test("an offline event needs no contact inbox but hashed identity and the in-store action source", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seed(tx)

      expect(await violation(tx, (t) => insertEvent(t, ref, offline))).toBe(
        undefined,
      )
      expect(
        await violation(tx, (t) =>
          insertEvent(t, ref, { ...offline, userData: { ph: [HASH] } }),
        ),
      ).toBe(undefined)
      for (const userData of [null, {}, { em: [] }, { fn: [HASH] }]) {
        expect(
          await violation(tx, (t) =>
            insertEvent(t, ref, { ...offline, userData }),
          ),
        ).toBe(CHECK_VIOLATION)
      }
      expect(
        await violation(tx, (t) =>
          insertEvent(t, ref, { ...offline, actionSource: "chat" }),
        ),
      ).toBe(CHECK_VIOLATION)
    }))

  test("offline and a missing contact inbox imply each other", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seed(tx)

      expect(
        await violation(tx, (t) =>
          insertEvent(t, ref, {
            ...offline,
            contactInboxId: ref.contactInboxId,
          }),
        ),
      ).toBe(CHECK_VIOLATION)
      expect(
        await violation(tx, (t) =>
          insertEvent(t, ref, { source: "manual", contactInboxId: null }),
        ),
      ).toBe(CHECK_VIOLATION)
    }))

  test("only import and offline rows may carry an import id", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seed(tx)
      const [row] = await insertImport(tx, ref)

      expect(
        await violation(tx, (t) =>
          insertEvent(t, ref, { source: "import", importId: row.id }),
        ),
      ).toBe(undefined)
      expect(
        await violation(tx, (t) =>
          insertEvent(t, ref, { ...offline, importId: row.id }),
        ),
      ).toBe(undefined)
      for (const source of [
        "manual",
        "flowStep",
        "triggerAction",
        "manualTest",
      ] as const) {
        expect(
          await violation(tx, (t) =>
            insertEvent(t, ref, { source, importId: row.id }),
          ),
        ).toBe(CHECK_VIOLATION)
      }
    }))

  test("deleting an import keeps its events as import events and clears the link", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seed(tx)
      const [row] = await insertImport(tx, ref)
      await insertEvent(tx, ref, {
        source: "import",
        importId: row.id,
        sourceKey: "import-link",
      })

      await tx
        .delete(schema.importModel)
        .where(eq(schema.importModel.id, row.id))
      const [event] = await tx.query.metaCapiEventModel.findMany({
        where: { workspaceId: ref.workspaceId, sourceKey: "import-link" },
      })

      expect(event?.importId).toBeNull()
      expect(event?.source).toBe("import")
    }))

  test("reads an offline row through its relations without a contact inbox", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seed(tx)
      await insertEvent(tx, ref, { ...offline, sourceKey: "offline-read" })

      const [event] = await tx.query.metaCapiEventModel.findMany({
        where: { workspaceId: ref.workspaceId, sourceKey: "offline-read" },
        with: { contactInbox: true, import: true, resendOf: true },
      })

      expect(event?.contactInbox).toBeNull()
      expect(event?.import).toBeNull()
      expect(event?.resendOf).toBeNull()
    }))

  test("an import of conversion events needs an inbox", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seed(tx)

      expect(
        await violation(tx, (t) => insertImport(t, ref, { inboxId: null })),
      ).toBe(CHECK_VIOLATION)
      expect(
        await violation(tx, (t) =>
          insertImport(t, ref, {
            inboxId: null,
            type: "products",
            meta: {
              columnMap: { name: "name" },
              createMissingCategories: true,
            },
          }),
        ),
      ).toBe(undefined)
    }))

  test("one pending or processing conversion import per inbox", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seed(tx)
      await insertImport(tx, ref, { status: "processing" })

      expect(await violation(tx, (t) => insertImport(t, ref))).toBe(
        UNIQUE_VIOLATION,
      )
      expect(
        await violation(tx, (t) =>
          insertImport(t, ref, { status: "completed" }),
        ),
      ).toBe(undefined)
      expect(
        await violation(tx, (t) =>
          insertImport(t, ref, { status: "cancelled" }),
        ),
      ).toBe(undefined)
    }))

  test("a rule's value follows its value source", () =>
    withRolledBackTransaction(db, async (tx) => {
      const ref = await seed(tx)
      const rule = (
        inner: DatabaseClient,
        overrides: Partial<typeof schema.adsConversionRuleModel.$inferInsert>,
      ) =>
        inner.insert(schema.adsConversionRuleModel).values({
          workspaceId: ref.workspaceId,
          channel: "messenger",
          eventType: "purchase",
          trigger: { type: "contactReplied", firstReplyOnly: false },
          ...overrides,
        })

      expect(await violation(tx, (t) => rule(t, {}))).toBe(undefined)
      expect(
        await violation(tx, (t) =>
          rule(t, { valueSource: "fixed", value: "10", currency: "USD" }),
        ),
      ).toBe(undefined)
      // An order total takes value and currency from the order, so the rule stores neither.
      expect(
        await violation(tx, (t) => rule(t, { valueSource: "orderTotal" })),
      ).toBe(undefined)
      for (const bad of [
        { valueSource: "fixed", currency: "USD" },
        { valueSource: "fixed", value: "10" },
        { valueSource: "none", value: "1" },
        { valueSource: "none", currency: "USD" },
        { valueSource: "orderTotal", currency: "USD" },
        { valueSource: "fixed", value: "-1", currency: "USD" },
      ] as const) {
        expect(await violation(tx, (t) => rule(t, bad))).toBe(CHECK_VIOLATION)
      }
    }))
})
