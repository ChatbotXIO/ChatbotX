// @vitest-environment node

/**
 * The identity-phone backfill against real PostgreSQL. Run with
 * `pnpm --filter @chatbotx.io/database exec dotenv -e ../../.env -- vitest run
 * __tests__/integration/backfill-identity-phone.test.ts` (also part of
 * `test:db`). Every test mints its own workspace and the run is scoped to it, so
 * no other row is read or written and the tests do not depend on each other;
 * the workspace is removed afterwards.
 */
import { eq, type SQL, sql } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import { afterAll, describe, expect, test, vi } from "vitest"
import { realDatabaseUrl } from "./database-url"

vi.mock("@chatbotx.io/redis", () => ({ invalidateCacheByTags: vi.fn() }))

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)("identity phone backfill", async () => {
  const { db } = await import("../../src/client")
  const {
    contactInboxModel,
    contactModel,
    inboxModel,
    userModel,
    workspaceModel,
  } = await import("../../src/schema")
  const { runIdentityPhoneBackfill } = await import(
    "../../scripts/backfill-identity-phone"
  )

  const created: { workspaceId: string; ownerId: string }[] = []
  const unique = `${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(-9)
  let counter = 0
  const next = () => {
    counter += 1
    return `${unique}${counter}`
  }

  const world = async () => {
    const [owner] = await db
      .insert(userModel)
      .values({ email: `idphone-${next()}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "idphone", ownerId: owner.id })
      .returning({ id: workspaceModel.id })
    created.push({ workspaceId: workspace.id, ownerId: owner.id })
    const workspaceId = workspace.id
    const inbox = async (channel: string) =>
      (
        await db
          .insert(inboxModel)
          .values({ workspaceId, name: channel, channel, sourceId: next() })
          .returning({ id: inboxModel.id })
      )[0]?.id as string

    const contact = async (
      inboxId: string,
      channel: string,
      sourceId: string,
      extra: {
        sourceUserId?: string
        phoneNumber?: string
        contactId?: string
      } = {},
    ) => {
      const contactId =
        extra.contactId ??
        (
          await db
            .insert(contactModel)
            .values({ workspaceId, phoneNumber: extra.phoneNumber })
            .returning({ id: contactModel.id })
        )[0]?.id
      if (!contactId) {
        throw new Error("contact not created")
      }
      await db.insert(contactInboxModel).values({
        contactId,
        originalContactId: contactId,
        inboxId,
        channel,
        source: "direct",
        sourceId,
        sourceUserId: extra.sourceUserId,
      })
      return contactId
    }
    const phoneOf = async (contactId: string) =>
      (
        await db.query.contactModel.findFirst({
          where: { id: contactId },
          columns: { phoneNumber: true },
        })
      )?.phoneNumber
    const run = (
      overrides: { dryRun?: boolean; batchSize?: number } = {},
      database: Parameters<typeof runIdentityPhoneBackfill>[1] = {},
    ) =>
      runIdentityPhoneBackfill(
        {
          dryRun: false,
          batchSize: 100,
          pauseMs: 0,
          workspaceId,
          ...overrides,
        },
        { invalidate: vi.fn(), ...database },
      )
    return { inbox, contact, phoneOf, run, workspaceId }
  }

  afterAll(async () => {
    for (const { workspaceId, ownerId } of created) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, ownerId))
    }
  })

  test("a dry run counts what it would fill and writes nothing", async () => {
    const w = await world()
    const inbox = await w.inbox("whatsapp")
    const id = await w.contact(inbox, "whatsapp", `84${next()}`)

    const summary = await w.run({ dryRun: true })

    expect(summary).toMatchObject({ scanned: 1, wouldFill: 1, filled: 0 })
    expect(await w.phoneOf(id)).toBeNull()
  })

  test("fills an empty phone with +<wa_id> across keyset pages, and keeps a set phone", async () => {
    const w = await world()
    const inbox = await w.inbox("whatsapp")
    const ids = {
      empty: await w.contact(inbox, "whatsapp", `84${next()}`),
      second: await w.contact(inbox, "whatsapp", `85${next()}`),
      third: await w.contact(inbox, "whatsapp", `86${next()}`),
      set: await w.contact(inbox, "whatsapp", `87${next()}`, {
        phoneNumber: "0901 234 567",
      }),
    }
    const sourceIdOf = async (contactId: string) =>
      (
        await db.query.contactInboxModel.findFirst({
          where: { contactId },
          columns: { sourceId: true },
        })
      )?.sourceId

    const summary = await w.run({ batchSize: 2 })

    expect(summary).toMatchObject({ filled: 3, conflicts: 0 })
    expect(await w.phoneOf(ids.empty)).toBe(`+${await sourceIdOf(ids.empty)}`)
    expect(await w.phoneOf(ids.second)).toBe(`+${await sourceIdOf(ids.second)}`)
    expect(await w.phoneOf(ids.third)).toBe(`+${await sourceIdOf(ids.third)}`)
    expect(await w.phoneOf(ids.set)).toBe("0901 234 567")
  })

  /** Runs `beforeWrite` just before the guarded UPDATE (the 2nd transaction of a run: the scan is the 1st). */
  const racingBeforeWrite = (beforeWrite: () => Promise<unknown>) => {
    let calls = 0
    return {
      execute: db.execute.bind(db),
      transaction: (async (callback: Parameters<typeof db.transaction>[0]) => {
        calls += 1
        if (calls === 2) {
          await beforeWrite()
        }
        return await db.transaction(callback)
      }) as typeof db.transaction,
    }
  }

  test("a write that hits its statement timeout rolls the batch back, fails visibly, and a re-run fills it", async () => {
    const { IdentityPhoneWriteError } = await import(
      "../../scripts/backfill-identity-phone"
    )
    const w = await world()
    const inbox = await w.inbox("whatsapp")
    const first = await w.contact(inbox, "whatsapp", `84${next()}`)
    const second = await w.contact(inbox, "whatsapp", `85${next()}`)
    const dialect = new PgDialect()
    // The real write transaction, with its 60s cap shortened to 100ms and a
    // slow statement ahead of the UPDATE that the cap has to cut off.
    const slowWrite = {
      execute: db.execute.bind(db),
      transaction: (async (callback: Parameters<typeof db.transaction>[0]) =>
        await db.transaction(async (tx) => {
          let writes = 0
          const execute = tx.execute.bind(tx)
          tx.execute = ((query: SQL) => {
            const text = dialect.sqlToQuery(query).sql
            if (text.includes("SET LOCAL statement_timeout")) {
              writes += 1
              return execute(sql.raw("SET LOCAL statement_timeout = '100ms'"))
            }
            if (text.includes("UPDATE") && writes > 0) {
              return execute(sql`SELECT pg_sleep(2)`)
            }
            return execute(query)
          }) as typeof tx.execute
          return await callback(tx)
        })) as typeof db.transaction,
    }

    await expect(w.run({}, { database: slowWrite })).rejects.toBeInstanceOf(
      IdentityPhoneWriteError,
    )
    expect(await w.phoneOf(first)).toBeNull()
    expect(await w.phoneOf(second)).toBeNull()

    const again = await w.run()

    expect(again).toMatchObject({ filled: 2, conflicts: 0 })
    expect((await w.phoneOf(first))?.startsWith("+84")).toBe(true)
    expect((await w.phoneOf(second))?.startsWith("+85")).toBe(true)
  })

  test("a page where no contact qualifies does not end the scan: the next page is still filled", async () => {
    const w = await world()
    const inbox = await w.inbox("whatsapp")
    await w.contact(inbox, "whatsapp", `84${next()}`, { phoneNumber: "+1 1" })
    await w.contact(inbox, "whatsapp", `85${next()}`, { phoneNumber: "+1 2" })
    const empty = await w.contact(inbox, "whatsapp", `86${next()}`)

    const summary = await w.run({ batchSize: 2 })

    expect(summary).toMatchObject({ scanned: 1, filled: 1, conflicts: 0 })
    expect((await w.phoneOf(empty))?.startsWith("+86")).toBe(true)
  })

  const markAs = async (contactId: string, cleared: boolean) =>
    await db.execute(
      cleared
        ? sql`UPDATE "Contact" SET "phoneNumberClearedAt" = now() WHERE id = ${contactId}::bigint`
        : sql`UPDATE "Contact" SET "phoneNumber" = '' WHERE id = ${contactId}::bigint`,
    )
  const capturePhone = async (
    workspaceId: string,
    contactId: string,
    inboxId: string,
  ) =>
    await db.execute(sql`
      INSERT INTO "ContactInfoCapture"
        ("workspaceId", "sourceType", "sourceId", "infoType", "contactId",
         "contactInboxId", "inboxId", "conversationId", "createdAt")
      VALUES (${workspaceId}::bigint, 'broadcast', 1, 'phone', ${contactId}::bigint,
        1, ${inboxId}::bigint, 1, now())
    `)

  test("never fills a cleared marker, a '' phone or a contact with a captured phone (dry run and apply)", async () => {
    const w = await world()
    const inbox = await w.inbox("whatsapp")
    const cleared = await w.contact(inbox, "whatsapp", `84${next()}`)
    const blank = await w.contact(inbox, "whatsapp", `85${next()}`)
    const captured = await w.contact(inbox, "whatsapp", `86${next()}`)
    const fresh = await w.contact(inbox, "whatsapp", `87${next()}`)
    await markAs(cleared, true)
    await markAs(blank, false)
    await capturePhone(w.workspaceId, captured, inbox)

    const dry = await w.run({ dryRun: true })
    expect(dry).toMatchObject({
      scanned: 4,
      wouldFill: 1,
      skippedCleared: 1,
      skippedBlankPhone: 1,
      skippedCaptured: 1,
    })

    const applied = await w.run()
    expect(applied).toMatchObject({
      filled: 1,
      skippedCleared: 1,
      skippedBlankPhone: 1,
      skippedCaptured: 1,
      conflicts: 0,
    })
    expect(await w.phoneOf(cleared)).toBeNull()
    expect(await w.phoneOf(blank)).toBe("")
    expect(await w.phoneOf(captured)).toBeNull()
    expect((await w.phoneOf(fresh))?.startsWith("+87")).toBe(true)
  })

  test("a clear committed between the select and the write wins and is a conflict", async () => {
    const w = await world()
    const inbox = await w.inbox("whatsapp")
    const lost = await w.contact(inbox, "whatsapp", `84${next()}`)
    const racing = racingBeforeWrite(() => markAs(lost, true))

    const summary = await w.run({}, { database: racing })

    expect(summary).toMatchObject({ filled: 0, conflicts: 1 })
    expect(await w.phoneOf(lost)).toBeNull()
  })

  test("skips a scoped user id and a voice caller id; a non-phone channel is not scanned", async () => {
    const w = await world()
    const whatsapp = await w.inbox("whatsapp")
    const voice = await w.inbox("voice")
    const messenger = await w.inbox("messenger")
    const scoped = await w.contact(
      whatsapp,
      "whatsapp",
      "US.13491208655302741918",
      {
        sourceUserId: "US.13491208655302741918",
      },
    )
    const caller = await w.contact(voice, "voice", "+14155550123")
    const anonymous = await w.contact(voice, "voice", `anonymous:${next()}`)
    const page = await w.contact(messenger, "messenger", `1234567${next()}`)

    const summary = await w.run()

    expect(summary).toMatchObject({
      scanned: 3,
      filled: 0,
      skippedNotAPhone: 3,
    })
    for (const id of [scoped, caller, anonymous, page]) {
      expect(await w.phoneOf(id)).toBeNull()
    }
  })

  test("a contact with identities in two inboxes gets the oldest inbox's", async () => {
    const w = await world()
    const older = await w.inbox("whatsapp")
    const newer = await w.inbox("whatsapp")
    const oldId = `84${next()}`
    const contactId = await w.contact(newer, "whatsapp", `85${next()}`)
    await w.contact(older, "whatsapp", oldId, { contactId })

    await w.run()

    expect(await w.phoneOf(contactId)).toBe(`+${oldId}`)
  })

  test("a phone written between the select and the write wins and is reported as a conflict", async () => {
    const w = await world()
    const inbox = await w.inbox("whatsapp")
    const lost = await w.contact(inbox, "whatsapp", `84${next()}`)
    const won = await w.contact(inbox, "whatsapp", `85${next()}`)
    const racing = racingBeforeWrite(() =>
      db.execute(
        sql`UPDATE "Contact" SET "phoneNumber" = '+1 202 555 0100' WHERE id = ${lost}::bigint`,
      ),
    )

    const summary = await w.run({}, { database: racing })

    expect(summary).toMatchObject({ filled: 1, conflicts: 1 })
    expect(await w.phoneOf(lost)).toBe("+1 202 555 0100")
    expect((await w.phoneOf(won))?.startsWith("+85")).toBe(true)
  })

  test("a re-run fills nothing more", async () => {
    const w = await world()
    const inbox = await w.inbox("whatsapp")
    const id = await w.contact(inbox, "whatsapp", `84${next()}`)
    await w.run()
    const filled = await w.phoneOf(id)

    const again = await w.run()

    expect(again).toMatchObject({ scanned: 0, filled: 0 })
    expect(await w.phoneOf(id)).toBe(filled)
  })

  test("a contact that already has a phone is never physically rewritten (xmin unchanged), also not on a re-run", async () => {
    const w = await world()
    const inbox = await w.inbox("whatsapp")
    const kept = await w.contact(inbox, "whatsapp", `84${next()}`, {
      phoneNumber: "+1 202 555 0100",
    })
    const filledId = await w.contact(inbox, "whatsapp", `85${next()}`)
    const xmins = async () => {
      const { rows } = await db.execute<{ id: string; xmin: string }>(
        sql`SELECT id::text AS id, xmin::text AS xmin FROM "Contact" WHERE id IN (${kept}::bigint, ${filledId}::bigint)`,
      )
      return new Map(rows.map((row) => [row.id, row.xmin]))
    }
    const before = await xmins()

    await w.run()
    const afterFirst = await xmins()
    await w.run()

    expect(afterFirst.get(kept)).toBe(before.get(kept))
    expect(afterFirst.get(filledId)).not.toBe(before.get(filledId))
    expect(await xmins()).toEqual(afterFirst)
  })

  test("prints one progress entry per page: inbox, cursor, rows scanned and changed, elapsed", async () => {
    const w = await world()
    const inbox = await w.inbox("whatsapp")
    const ids = [
      await w.contact(inbox, "whatsapp", `84${next()}`),
      await w.contact(inbox, "whatsapp", `85${next()}`),
      await w.contact(inbox, "whatsapp", `86${next()}`),
    ]
    const log = vi.fn()

    await w.run({ batchSize: 2 }, { log })

    const pages = log.mock.calls.filter(
      ([message]) => message === "identity phone backfill batch",
    )
    expect(pages).toHaveLength(2)
    expect(pages[0]?.[1]).toMatchObject({
      inboxId: inbox,
      inbox: "1/1",
      afterId: "0",
      scanned: 2,
      changed: 2,
      dryRun: false,
      elapsedMs: expect.any(Number),
    })
    expect(pages[1]?.[1]).toMatchObject({
      afterId: pages[0]?.[1].lastId,
      scanned: 1,
      changed: 1,
    })
    expect(ids).toHaveLength(3)
  })
})
