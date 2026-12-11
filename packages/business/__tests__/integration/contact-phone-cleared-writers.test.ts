// @vitest-environment node

/**
 * `Contact.phoneNumberClearedAt` through the contact service on a real
 * Postgres: which writes record or lift the marker (by provenance), and that the
 * automatic fills (`fillEmptyPhoneNumber`, phone adoption) refuse a marked
 * contact in the UPDATE itself, so a clear committed after the caller's read
 * still wins. The database-layer fills are covered by
 * `packages/database/__tests__/integration/contact-phone-cleared.test.ts`.
 *
 * Commits for real, so each test deletes its workspace and owner afterwards.
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  contactModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

vi.hoisted(() => {
  process.env.DATABASE_POOL_MAX ??= "2"
})

const realDatabaseUrl = (): string | null => {
  const url = process.env.DATABASE_URL
  if (!url) {
    return null
  }
  try {
    return new URL(url).port === "1" ? null : url
  } catch {
    return null
  }
}

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("@chatbotx.io/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/events")>()),
  emitContactInfoUpdated: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("../../src/audit/dispatcher", () => ({
  dispatchAuditRecord: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("../../src/platform/realtime-broadcast", () => ({
  queueWorkspaceRealtimeEvent: vi.fn().mockResolvedValue(undefined),
}))

const { contactService } = await import("../../src/contact")

const databaseUrl = realDatabaseUrl()

describe.skipIf(!databaseUrl)("phoneNumberClearedAt writers", () => {
  const created: { workspaceId: string; userId: string }[] = []

  beforeEach(() => {
    vi.spyOn(contactService, "invalidate").mockResolvedValue(undefined)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const { workspaceId, userId } of created.splice(0)) {
      await db.execute(
        sql`DELETE FROM "ContactInfoCapture" WHERE "workspaceId" = ${workspaceId}::bigint`,
      )
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const seed = async (
    values: Partial<typeof contactModel.$inferInsert> = {},
  ) => {
    const suffix = createId()
    const [owner] = await db
      .insert(userModel)
      .values({ email: `pcw-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `pcw-${suffix}`, ownerId: owner.id })
      .returning({ id: workspaceModel.id })
    created.push({ workspaceId: workspace.id, userId: owner.id })
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId: workspace.id, ...values })
      .returning()
    return {
      workspaceId: workspace.id,
      contact,
      ctx: { workspaceId: workspace.id, id: contact.id },
    }
  }

  const rowOf = async (id: string) =>
    await db.query.contactModel.findFirst({
      where: { id },
      columns: { phoneNumber: true, phoneNumberClearedAt: true, email: true },
    })

  describe("marker rules by provenance", () => {
    test("a member clear (writes '') marks it, and a member non-empty phone lifts it", async () => {
      const { ctx } = await seed({ phoneNumber: "+84900000001" })

      await contactService.updateFieldsAndCustomFields(
        ctx,
        { phoneNumber: "" },
        "operatorEntered",
      )
      const cleared = await rowOf(ctx.id)
      expect(cleared?.phoneNumber).toBe("")
      expect(cleared?.phoneNumberClearedAt).toBeInstanceOf(Date)

      await contactService.updateFieldsAndCustomFields(
        ctx,
        { phoneNumber: "+84900000002" },
        "operatorEntered",
      )
      expect(await rowOf(ctx.id)).toMatchObject({
        phoneNumber: "+84900000002",
        phoneNumberClearedAt: null,
      })
    })

    test("a member clear of an already-empty '' phone still records the intent", async () => {
      const { ctx } = await seed({ phoneNumber: "" })

      await contactService.updateFieldsAndCustomFields(
        ctx,
        { phoneNumber: "" },
        "operatorEntered",
      )

      expect((await rowOf(ctx.id))?.phoneNumberClearedAt).toBeInstanceOf(Date)
    })

    test("a flow unset marks it", async () => {
      const { workspaceId, ctx } = await seed({ phoneNumber: "+84900000003" })

      await contactService.unsetRichSystemFieldByKey({
        workspaceId,
        contactId: ctx.id,
        fieldName: "phone",
      })

      expect(await rowOf(ctx.id)).toMatchObject({ phoneNumber: null })
      expect((await rowOf(ctx.id))?.phoneNumberClearedAt).toBeInstanceOf(Date)
    })

    test("an erasure of a never-populated phone still marks it", async () => {
      const { ctx } = await seed()

      await contactService.updateWithInfo(ctx, { phoneNumber: null }, "erased")

      expect((await rowOf(ctx.id))?.phoneNumberClearedAt).toBeInstanceOf(Date)
    })

    test("customerProvided and providerSynced writes leave the marker alone", async () => {
      const { ctx } = await seed({ phoneNumberClearedAt: new Date() })
      const marker = (await rowOf(ctx.id))?.phoneNumberClearedAt

      await contactService.updateWithInfo(
        ctx,
        { phoneNumber: "+84900000004" },
        "customerProvided",
      )
      await contactService.updateWithInfo(
        ctx,
        { phoneNumber: null },
        "providerSynced",
      )

      expect((await rowOf(ctx.id))?.phoneNumberClearedAt).toEqual(marker)
    })

    test("an email-only update leaves the marker alone, set or not", async () => {
      const marked = await seed({ phoneNumberClearedAt: new Date() })
      const unmarked = await seed()

      await contactService.updateWithInfo(
        marked.ctx,
        { email: "a@b.co" },
        "operatorEntered",
      )
      await contactService.updateWithInfo(
        unmarked.ctx,
        { email: "c@d.co" },
        "operatorEntered",
      )

      expect((await rowOf(marked.ctx.id))?.phoneNumberClearedAt).toBeInstanceOf(
        Date,
      )
      expect((await rowOf(unmarked.ctx.id))?.phoneNumberClearedAt).toBeNull()
    })
  })

  describe("fillEmptyPhoneNumber", () => {
    test("fills a never-cleared empty phone", async () => {
      const { workspaceId, contact } = await seed()

      const filled = await contactService.fillEmptyPhoneNumber({
        workspaceId,
        existing: contact,
        phoneNumber: "+84900000005",
      })

      expect(filled?.phoneNumber).toBe("+84900000005")
    })

    test("refuses a marked row, for NULL and for ''", async () => {
      for (const phoneNumber of [null, ""]) {
        const { workspaceId, contact } = await seed({
          phoneNumber,
          phoneNumberClearedAt: new Date(),
        })

        const filled = await contactService.fillEmptyPhoneNumber({
          workspaceId,
          existing: contact,
          phoneNumber: "+84900000006",
        })

        expect(filled).toBeUndefined()
        expect((await rowOf(contact.id))?.phoneNumber).toBe(phoneNumber)
      }
    })

    test("an unmarked '' phone (an older member clear) is not refilled", async () => {
      const { workspaceId, contact } = await seed({ phoneNumber: "" })

      const filled = await contactService.fillEmptyPhoneNumber({
        workspaceId,
        existing: contact,
        phoneNumber: "+84900000012",
      })

      expect(filled).toBeUndefined()
      expect((await rowOf(contact.id))?.phoneNumber).toBe("")
    })

    test("an empty phone with a phone capture row is not filled, and not adopted", async () => {
      const { workspaceId, contact } = await seed()
      await db.execute(sql`
        INSERT INTO "ContactInfoCapture"
          ("workspaceId", "sourceType", "sourceId", "infoType", "contactId",
           "contactInboxId", "inboxId", "conversationId", "createdAt")
        VALUES (${workspaceId}::bigint, 'broadcast', 1, 'phone', ${contact.id}::bigint,
          1, 1, 1, now())
      `)

      const filled = await contactService.fillEmptyPhoneNumber({
        workspaceId,
        existing: contact,
        phoneNumber: "+84900000013",
      })
      const adoption = await db.transaction(
        async (tx) =>
          await contactService.adoptPhoneNumberIfSafeInTransaction(
            { workspaceId, id: contact.id, newPhone: "84900000014" },
            tx,
          ),
      )

      expect(filled).toBeUndefined()
      expect(adoption).toEqual({ suppressed: true })
      expect((await rowOf(contact.id))?.phoneNumber).toBeNull()
    })

    test("a clear committed between the caller's stale read and the fill wins", async () => {
      const { workspaceId, contact } = await seed()
      // `contact` is the stale read: it carries no marker.
      expect(contact.phoneNumberClearedAt).toBeNull()
      await contactService.updateFieldsAndCustomFields(
        { workspaceId, id: contact.id },
        { phoneNumber: "" },
        "operatorEntered",
      )

      const filled = await contactService.fillEmptyPhoneNumber({
        workspaceId,
        existing: contact,
        phoneNumber: "+84900000007",
      })

      expect(filled).toBeUndefined()
      expect((await rowOf(contact.id))?.phoneNumber).toBe("")
    })
  })

  describe("adoptPhoneNumberIfSafeInTransaction", () => {
    test("reports a cleared empty phone as suppressed and writes nothing", async () => {
      const { workspaceId, contact } = await seed({
        phoneNumberClearedAt: new Date(),
      })

      const adoption = await db.transaction(
        async (tx) =>
          await contactService.adoptPhoneNumberIfSafeInTransaction(
            { workspaceId, id: contact.id, newPhone: "84900000008" },
            tx,
          ),
      )

      expect(adoption).toEqual({ suppressed: true })
      expect((await rowOf(contact.id))?.phoneNumber).toBeNull()
    })

    test("still adopts an empty never-cleared phone and rotates a stored non-empty one", async () => {
      const empty = await seed()
      const rotating = await seed({
        phoneNumber: "+84900000009",
        phoneNumberClearedAt: new Date(),
      })

      const filled = await db.transaction(
        async (tx) =>
          await contactService.adoptPhoneNumberIfSafeInTransaction(
            {
              workspaceId: empty.workspaceId,
              id: empty.contact.id,
              newPhone: "84900000010",
            },
            tx,
          ),
      )
      const rotated = await db.transaction(
        async (tx) =>
          await contactService.adoptPhoneNumberIfSafeInTransaction(
            {
              workspaceId: rotating.workspaceId,
              id: rotating.contact.id,
              previousPhone: "84900000009",
              newPhone: "84900000011",
            },
            tx,
          ),
      )

      expect(filled).toMatchObject({ updated: { phoneNumber: "+84900000010" } })
      expect(rotated).toMatchObject({
        updated: { phoneNumber: "+84900000011" },
      })
    })
  })
})
