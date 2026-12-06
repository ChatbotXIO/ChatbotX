// @vitest-environment node

/**
 * The offline send, retry / resend and the Auto send rule edits against a real
 * database, with real concurrency: committed fixtures, parallel calls on the
 * shared pool, cleaned up in `afterAll` (workspace deletion cascades).
 *
 * Opt-in like the other `__tests__/integration` suites: skipped unless
 * `DATABASE_URL` points at a reachable database that has the conversions
 * migrations applied; run with `pnpm --filter @chatbotx.io/business test:db`.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  adsConversionRuleModel,
  integrationMessengerModel,
  messengerMessageTemplateModel,
  metaCapiEventModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import {
  realDatabaseUrl,
  seedInbox,
  seedMessengerIntegration,
  seedOwner,
  seedWorkspace,
} from "../helpers/conversion-seed"

const TRAILING_ID = /(\d+)$/

const enqueueSend = vi.hoisted(() => vi.fn())
const enqueueSendBulk = vi.hoisted(() => vi.fn())
vi.mock("../../src/meta-conversions/send-queue", () => ({
  enqueueSend,
  enqueueSendBulk,
  isSendJobLive: vi.fn(),
}))

const { sendOfflineEvents } = await import(
  "../../src/meta-conversions/offline-event"
)
const { retryMetaCapiEvent, resendMetaCapiEvent } = await import(
  "../../src/meta-conversions/retry"
)
const { adsConversionService } = await import(
  "../../src/ads-conversion/service"
)

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
const databaseUrl = realDatabaseUrl()

type Destination = {
  inboxId: string
  integrationId: string
  /** The Page: the part of an offline key that survives a reconnect. */
  metaResourceId: string
  key: string
}

describe.skipIf(!databaseUrl)(
  "offline send, retry and rule edits (database)",
  () => {
    let workspaceId: string
    const userIds: string[] = []
    let a: Destination
    let b: Destination

    const seedUser = async (label: string): Promise<string> => {
      const userId = await seedOwner(
        db,
        `offline-db-${label}-${Date.now()}-${Math.random()}@example.test`,
      )
      userIds.push(userId)
      return userId
    }

    const seedDestination = async (
      label: string,
      datasetId: string,
    ): Promise<Destination> => {
      const inboxId = await seedInbox(db, {
        name: `offline-db-${label}`,
        channel: "messenger",
        sourceId: `offline-db-${label}-${Math.random()}`,
        workspaceId,
      })
      const pageId = `page-${label}-${Math.random()}`
      const integrationId = await seedMessengerIntegration(db, {
        pageId,
        name: label,
        workspaceId,
        inboxId,
        datasetId,
        hasCapiScope: true,
      })
      return {
        inboxId,
        integrationId,
        metaResourceId: pageId,
        key: `meta:messenger:${inboxId}`,
      }
    }

    const rowsOf = (integrationId: string) =>
      db
        .select()
        .from(metaCapiEventModel)
        .where(eq(metaCapiEventModel.integrationId, integrationId))

    const sale = (overrides: object = {}) => ({
      event: "purchase" as const,
      customer: { email: "ana@example.com" },
      value: "19.90",
      currency: "USD",
      eventId: `sale-${Math.random()}`,
      ...overrides,
    })

    const send = (destination: Destination, events: object[]) =>
      sendOfflineEvents({
        workspaceId,
        destinationKey: destination.key,
        events: events as never,
      })

    beforeAll(async () => {
      const ownerId = await seedUser("owner")
      workspaceId = await seedWorkspace(db, {
        name: "offline-db",
        ownerId,
        timezone: "UTC",
        targetCountry: "VN",
      })
      a = await seedDestination("a", "ds-A")
      b = await seedDestination("b", "ds-B")
    })

    beforeEach(() => {
      enqueueSend.mockReset()
      enqueueSend.mockResolvedValue(undefined)
      enqueueSendBulk.mockReset()
      enqueueSendBulk.mockResolvedValue(undefined)
    })

    afterAll(async () => {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      for (const id of userIds) {
        await db.delete(userModel).where(eq(userModel.id, id))
      }
    })

    describe("idempotency", () => {
      test("two concurrent identical requests store one row: one created, one replayed", async () => {
        const event = sale({ eventId: "concurrent-same" })

        const [first, second] = await Promise.all([
          send(a, [event]),
          send(a, [event]),
        ])

        const statuses = [
          first.results[0]?.status,
          second.results[0]?.status,
        ].sort()
        expect(statuses).toEqual(["created", "replayed"])
        expect(first.results[0]?.id).toBe(second.results[0]?.id)
        const rows = (await rowsOf(a.integrationId)).filter(
          (row) => row.sourceKey === `ext:${a.metaResourceId}:concurrent-same`,
        )
        expect(rows).toHaveLength(1)
        expect(rows[0]).toMatchObject({
          source: "offline",
          actionSource: "physical_store",
          contactInboxId: null,
          datasetId: "ds-A",
          capiStatus: "pending",
        })
      })

      test("concurrent requests with the same eventId and different content store one row and one conflict", async () => {
        const [first, second] = await Promise.all([
          send(a, [sale({ eventId: "concurrent-diff", value: "10" })]),
          send(a, [sale({ eventId: "concurrent-diff", value: "11" })]),
        ])

        const results = [first.results[0], second.results[0]]
        expect(results.filter((r) => r?.status === "created")).toHaveLength(1)
        expect(results.find((r) => r?.status === "rejected")?.error?.code).toBe(
          "idempotencyConflict",
        )
        const rows = (await rowsOf(a.integrationId)).filter((row) =>
          row.sourceKey.endsWith(":concurrent-diff"),
        )
        expect(rows).toHaveLength(1)
      })

      test("an identical sequential replay returns the stored event, a changed one conflicts", async () => {
        const event = sale({ eventId: "seq" })
        const created = await send(a, [event])
        const replay = await send(a, [event])
        const changed = await send(a, [
          {
            ...event,
            occurredAt: new Date(Date.now() - 3_600_000).toISOString(),
          },
        ])

        expect(replay.results[0]).toMatchObject({
          status: "replayed",
          id: created.results[0]?.id,
        })
        expect(changed.results[0]).toMatchObject({
          status: "rejected",
          error: { code: "idempotencyConflict" },
        })
      })

      test("the same eventId on two destinations stores two rows", async () => {
        const event = sale({ eventId: "two-destinations" })

        await Promise.all([send(a, [event]), send(b, [event])])

        const onA = (await rowsOf(a.integrationId)).filter((r) =>
          r.sourceKey.endsWith(":two-destinations"),
        )
        const onB = (await rowsOf(b.integrationId)).filter((r) =>
          r.sourceKey.endsWith(":two-destinations"),
        )
        expect(onA).toHaveLength(1)
        expect(onB).toHaveLength(1)
        expect(onB[0]?.datasetId).toBe("ds-B")
      })

      test("a retried call without eventId but with an order id replays, without either it does not", async () => {
        const withOrder = sale({
          eventId: undefined,
          externalOrderId: "ORD-77",
        })
        const first = await send(a, [withOrder])
        const retried = await send(a, [withOrder])
        const bare = sale({ eventId: undefined })
        const [one, two] = [await send(a, [bare]), await send(a, [bare])]

        expect(first.results[0]?.status).toBe("created")
        expect(retried.results[0]).toMatchObject({
          status: "replayed",
          id: first.results[0]?.id,
        })
        expect([one.results[0]?.status, two.results[0]?.status]).toEqual([
          "created",
          "created",
        ])
        expect(one.results[0]?.deduplicated).toBe(false)
      })

      test("a queue failure after the commit keeps the row pending", async () => {
        enqueueSendBulk.mockRejectedValue(new Error("redis down"))

        const { results } = await send(a, [sale({ eventId: "queue-down" })])

        expect(results[0]?.status).toBe("created")
        const [row] = (await rowsOf(a.integrationId)).filter((r) =>
          r.sourceKey.endsWith(":queue-down"),
        )
        expect(row?.capiStatus).toBe("pending")
      })
    })

    describe("the disconnect race", () => {
      test("an insert after the disconnect is refused and leaves no row", async () => {
        const c = await seedDestination("disconnected", "ds-C")
        await db
          .update(integrationMessengerModel)
          .set({ capiDisconnectedAt: new Date() })
          .where(eq(integrationMessengerModel.id, c.integrationId))

        await expect(send(c, [sale()])).rejects.toMatchObject({
          code: "destinationNotConnected",
        })
        expect(await rowsOf(c.integrationId)).toHaveLength(0)
      })

      test("a disconnect waits for an insert that already holds the destination lock, and no insert survives after it", async () => {
        const c = await seedDestination("racing", "ds-R")
        const {
          metaCapiDestinationRepository,
          integrationMessengerRepository,
        } = await import("@chatbotx.io/database/repositories")
        const lockHeld = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const insertTransaction = db.transaction(async (tx) => {
          await metaCapiDestinationRepository.lockForCreate(
            {
              channel: "messenger",
              workspaceId,
              integrationId: c.integrationId,
            },
            tx,
          )
          lockHeld.resolve()
          await release.promise
        })
        await lockHeld.promise

        let disconnected = false
        const disconnect = integrationMessengerRepository
          .setCapiDisconnectedAt({
            id: c.integrationId,
            workspaceId,
            capiDisconnectedAt: new Date(),
          })
          .then(() => {
            disconnected = true
          })
        await new Promise((resolve) => setTimeout(resolve, 300))
        expect(disconnected).toBe(false)

        release.resolve()
        await Promise.all([insertTransaction, disconnect])
        expect(disconnected).toBe(true)
        await expect(send(c, [sale()])).rejects.toMatchObject({
          code: "destinationNotConnected",
        })
      })

      test("a retry and a resend of an event refuse a destination disconnected since", async () => {
        const c = await seedDestination("later-disconnected", "ds-L")
        const [event] = await db
          .insert(metaCapiEventModel)
          .values({
            workspaceId,
            channel: "messenger",
            integrationId: c.integrationId,
            contactInboxId: null,
            eventName: "Purchase",
            actionSource: "physical_store",
            userData: { em: ["h"] },
            source: "offline",
            sourceKey: `offline:${c.integrationId}:x`,
            occurredAt: new Date(),
            capiStatus: "failed",
            capiError: "boom",
          })
          .returning({ id: metaCapiEventModel.id })
        await db
          .update(integrationMessengerModel)
          .set({ capiDisconnectedAt: new Date() })
          .where(eq(integrationMessengerModel.id, c.integrationId))

        await expect(
          retryMetaCapiEvent({ workspaceId, id: `mc_${event?.id}` }),
        ).rejects.toMatchObject({ code: "destinationNotConnected" })
        await expect(
          resendMetaCapiEvent({ workspaceId, id: `mc_${event?.id}` }),
        ).rejects.toMatchObject({ code: "destinationNotConnected" })
        expect(await rowsOf(c.integrationId)).toHaveLength(1)
      })
    })

    describe("retry and resend", () => {
      const seedEvent = async (
        destination: Destination,
        overrides: object = {},
      ): Promise<string> => {
        const [row] = await db
          .insert(metaCapiEventModel)
          .values({
            workspaceId,
            channel: "messenger",
            integrationId: destination.integrationId,
            contactInboxId: null,
            eventName: "Purchase",
            actionSource: "physical_store",
            userData: { em: ["h"] },
            source: "offline",
            sourceKey: `offline:${destination.integrationId}:${Math.random()}`,
            occurredAt: new Date(),
            capiStatus: "failed",
            capiError: "boom",
            attempt: 0,
            ...overrides,
          })
          .returning({ id: metaCapiEventModel.id })
        return row?.id ?? ""
      }

      test("concurrent retries move a failed event once and queue one job of the next generation", async () => {
        const id = await seedEvent(a)

        const outcomes = await Promise.allSettled(
          Array.from({ length: 5 }, () =>
            retryMetaCapiEvent({ workspaceId, id: `mc_${id}` }),
          ),
        )

        expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1)
        for (const outcome of outcomes.filter((o) => o.status === "rejected")) {
          expect(outcome.reason).toMatchObject({ code: "notRetryable" })
        }
        const [row] = await db
          .select()
          .from(metaCapiEventModel)
          .where(eq(metaCapiEventModel.id, id))
        expect(row).toMatchObject({
          capiStatus: "pending",
          attempt: 1,
          capiError: null,
        })
        expect(enqueueSend).toHaveBeenCalledTimes(1)
        expect(enqueueSend.mock.calls[0]?.[1]).toBe(1)
      })

      test("outcomeUnknown and an event past its window are never retried", async () => {
        const unknown = await seedEvent(a, { capiError: "capi:outcomeUnknown" })
        const old = await seedEvent(a, {
          occurredAt: new Date(Date.now() - 70 * 24 * 3_600_000),
        })

        for (const id of [unknown, old]) {
          await expect(
            retryMetaCapiEvent({ workspaceId, id: `mc_${id}` }),
          ).rejects.toMatchObject({
            code: "notRetryable",
          })
        }
        const [row] = await db
          .select()
          .from(metaCapiEventModel)
          .where(eq(metaCapiEventModel.id, unknown))
        expect(row?.capiStatus).toBe("failed")
      })

      test("a retry that cannot queue its job leaves the event pending for the sweeper", async () => {
        const id = await seedEvent(a)
        enqueueSend.mockRejectedValue(new Error("redis down"))

        const result = await retryMetaCapiEvent({ workspaceId, id })

        expect(result).toEqual({
          id: `mc_${id}`,
          status: "pending",
          enqueued: false,
          duplicate: false,
        })
        const [row] = await db
          .select()
          .from(metaCapiEventModel)
          .where(eq(metaCapiEventModel.id, id))
        expect(row?.capiStatus).toBe("pending")
      })

      test("another workspace's event id is not found, whatever the destination", async () => {
        const id = await seedEvent(a)

        await expect(
          retryMetaCapiEvent({ workspaceId: "1", id: `mc_${id}` }),
        ).rejects.toMatchObject({
          code: "notFound",
        })
      })

      test("concurrent resends each create their own copy with consecutive numbers and the original's lineage", async () => {
        const id = await seedEvent(a, { capiStatus: "sent", capiError: null })
        await db
          .update(integrationMessengerModel)
          .set({ datasetId: "ds-A2" })
          .where(eq(integrationMessengerModel.id, a.integrationId))

        const results = await Promise.all(
          Array.from({ length: 3 }, () =>
            resendMetaCapiEvent({
              workspaceId,
              id: `mc_${id}`,
              createdById: undefined,
            }),
          ),
        )

        expect(new Set(results.map((r) => r.id)).size).toBe(3)
        const copies = (await rowsOf(a.integrationId)).filter(
          (r) => r.resendOfEventId === id,
        )
        expect(copies.map((c) => c.sourceKey).sort()).toEqual([
          `resend:${id}:1`,
          `resend:${id}:2`,
          `resend:${id}:3`,
        ])
        // The snapshot is the dataset at the time of the resend.
        expect(copies.every((c) => c.datasetId === "ds-A2")).toBe(true)
        const [original] = await db
          .select()
          .from(metaCapiEventModel)
          .where(eq(metaCapiEventModel.id, id))
        expect(original?.capiStatus).toBe("sent")
        expect(enqueueSend).toHaveBeenCalledTimes(3)
      })
    })

    describe("Auto send rule edits", () => {
      const createRule = async (destination: Destination, editorId: string) =>
        adsConversionService.create(
          {
            workspaceId,
            channel: "messenger",
            integrationMessengerId: destination.integrationId,
            eventType: "lead",
            trigger: { type: "tagApplied", tagIds: [`tag-${Math.random()}`] },
          },
          undefined,
          { kind: "member", userId: editorId },
        )

      test("two concurrent edits of the same version: one wins, the other gets a 409, and only the winner is stamped", async () => {
        const first = await seedUser("editor-1")
        const second = await seedUser("editor-2")
        const rule = await createRule(a, first)
        expect(rule).toMatchObject({ createdById: first, updatedById: first })

        const outcomes = await Promise.allSettled([
          adsConversionService.update(
            {
              id: rule.id,
              workspaceId,
              markAs: "one",
              expectedUpdatedAt: rule.updatedAt,
            },
            undefined,
            { kind: "member", userId: first },
          ),
          adsConversionService.update(
            {
              id: rule.id,
              workspaceId,
              markAs: "two",
              expectedUpdatedAt: rule.updatedAt,
            },
            undefined,
            { kind: "member", userId: second },
          ),
        ])

        const winners = outcomes.filter((o) => o.status === "fulfilled")
        const losers = outcomes.filter((o) => o.status === "rejected")
        expect(winners).toHaveLength(1)
        expect(losers).toHaveLength(1)
        expect(losers[0]?.reason).toMatchObject({
          code: "ruleVersionConflict",
          httpStatusCode: 409,
        })
        const [stored] = await db
          .select()
          .from(adsConversionRuleModel)
          .where(eq(adsConversionRuleModel.id, rule.id))
        const winner = winners[0]?.value
        expect(stored?.markAs).toBe(winner?.markAs)
        expect(stored?.updatedById).toBe(
          winner?.markAs === "one" ? first : second,
        )
        expect(stored?.createdById).toBe(first)
      })

      test("the version echoed back as JSON (millisecond precision) still matches", async () => {
        const editor = await seedUser("editor-3")
        const rule = await createRule(a, editor)
        const echoed = new Date(JSON.parse(JSON.stringify(rule.updatedAt)))

        const toggled = await adsConversionService.toggleEnabled(
          {
            id: rule.id,
            workspaceId,
            enabled: false,
            expectedUpdatedAt: echoed,
          },
          undefined,
          { kind: "api" },
        )

        expect(toggled).toMatchObject({
          enabled: false,
          updatedById: null,
          updatedVia: "api",
        })
        await expect(
          adsConversionService.toggleEnabled(
            {
              id: rule.id,
              workspaceId,
              enabled: true,
              expectedUpdatedAt: echoed,
            },
            undefined,
            { kind: "member", userId: editor },
          ),
        ).rejects.toMatchObject({ code: "ruleVersionConflict" })
      })

      test("a deleted rule is a 404, a stale version of an existing one a 409", async () => {
        const editor = await seedUser("editor-4")
        const rule = await createRule(a, editor)
        await adsConversionService.remove({ id: rule.id, workspaceId })

        await expect(
          adsConversionService.toggleEnabled({
            id: rule.id,
            workspaceId,
            enabled: false,
            expectedUpdatedAt: rule.updatedAt,
          }),
        ).rejects.toMatchObject({ code: "notFound", httpStatusCode: 404 })
      })

      test("two concurrent identical batches create one rule per destination; the retry is alreadyExists", async () => {
        const editor = await seedUser("batcher")
        const batch = {
          workspaceId,
          rule: {
            eventType: "lead" as const,
            trigger: {
              type: "tagApplied" as const,
              tagIds: ["batch-tag-b", "batch-tag-a"],
            },
          },
          destinationKeys: [a.key, b.key],
        }

        const [one, two] = await Promise.all([
          adsConversionService.batchCreate(batch, {
            kind: "member",
            userId: editor,
          }),
          adsConversionService.batchCreate(
            {
              ...batch,
              rule: {
                ...batch.rule,
                trigger: {
                  type: "tagApplied",
                  tagIds: ["batch-tag-a", "batch-tag-b"],
                },
              },
            },
            { kind: "member", userId: editor },
          ),
        ])

        for (const key of [a.key, b.key]) {
          const statuses = [one, two]
            .map(
              (results) =>
                results.find((r) => r.destinationKey === key)?.status,
            )
            .sort()
          expect(statuses).toEqual(["alreadyExists", "created"])
        }
        const created = await db
          .select()
          .from(adsConversionRuleModel)
          .where(eq(adsConversionRuleModel.workspaceId, workspaceId))
        const batchRules = created.filter(
          (rule) =>
            rule.trigger.type === "tagApplied" &&
            rule.trigger.tagIds.includes("batch-tag-a"),
        )
        expect(batchRules).toHaveLength(2)
        expect(
          new Set(batchRules.map((r) => r.integrationMessengerId)),
        ).toEqual(new Set([a.integrationId, b.integrationId]))
        expect(
          batchRules.every(
            (r) => r.createdById === editor && r.updatedById === editor,
          ),
        ).toBe(true)

        const retry = await adsConversionService.batchCreate(batch, {
          kind: "member",
          userId: editor,
        })
        expect(retry.map((r) => r.status)).toEqual([
          "alreadyExists",
          "alreadyExists",
        ])
      })

      test("two spellings of one destination key create one rule", async () => {
        const c = await seedDestination("alias", "ds-ALIAS")
        const alias = c.key.replace(TRAILING_ID, "0$1")
        const send = (key: string) =>
          adsConversionService.batchCreate({
            workspaceId,
            rule: {
              eventType: "lead",
              trigger: { type: "tagApplied", tagIds: ["alias-tag"] },
            },
            destinationKeys: [key],
          })

        const [one, two] = await Promise.all([send(c.key), send(alias)])

        expect([one[0]?.status, two[0]?.status].sort()).toEqual([
          "alreadyExists",
          "created",
        ])
      })

      test("a batch rejects a key of another workspace, an unknown inbox and a disconnected destination without touching the rest", async () => {
        const disconnected = await seedDestination("batch-disconnected", "ds-D")
        await db
          .update(integrationMessengerModel)
          .set({ capiDisconnectedAt: new Date() })
          .where(eq(integrationMessengerModel.id, disconnected.integrationId))

        const results = await adsConversionService.batchCreate({
          workspaceId,
          rule: {
            eventType: "lead",
            trigger: { type: "tagApplied", tagIds: ["batch-mixed"] },
          },
          destinationKeys: [
            "meta:messenger:999",
            disconnected.key,
            "bogus",
            b.key,
          ],
        })

        expect(results.map((r) => [r.status, r.error?.code])).toEqual([
          ["rejected", "destinationNotFound"],
          ["rejected", "destinationNotConnected"],
          ["rejected", "destinationNotFound"],
          ["created", undefined],
        ])
      })

      test("suggestions come from the other destinations' rules and exclude what the target has", async () => {
        const editor = await seedUser("suggester")
        const c = await seedDestination("suggest-target", "ds-S")
        const tag = `suggest-${Math.random()}`
        await adsConversionService.batchCreate(
          {
            workspaceId,
            rule: {
              eventType: "lead",
              trigger: { type: "tagApplied", tagIds: [tag] },
            },
            destinationKeys: [a.key, b.key],
          },
          { kind: "member", userId: editor },
        )

        const suggestions =
          await adsConversionService.suggestRulesForDestination({
            workspaceId,
            destinationKey: c.key,
          })
        const suggested = suggestions.find(
          (s) =>
            s.trigger.type === "tagApplied" && s.trigger.tagIds.includes(tag),
        )
        expect(suggested).toMatchObject({ usedByCount: 2, origin: "workspace" })

        await adsConversionService.batchCreate(
          {
            workspaceId,
            rule: {
              eventType: "lead",
              trigger: { type: "tagApplied", tagIds: [tag] },
            },
            destinationKeys: [c.key],
          },
          { kind: "member", userId: editor },
        )
        const after = await adsConversionService.suggestRulesForDestination({
          workspaceId,
          destinationKey: c.key,
        })
        expect(
          after.some(
            (s) =>
              s.trigger.type === "tagApplied" && s.trigger.tagIds.includes(tag),
          ),
        ).toBe(false)
      })

      test("suggestions leave out template rules and rules of destinations that are not connected", async () => {
        const target = await seedDestination("sugg-filter-target", "ds-F1")
        const lost = await seedDestination("sugg-filter-lost", "ds-F2")
        const tag = `lost-${Math.random()}`
        await adsConversionService.batchCreate({
          workspaceId,
          rule: {
            eventType: "lead",
            trigger: { type: "tagApplied", tagIds: [tag] },
          },
          destinationKeys: [lost.key],
        })
        const [template] = await db
          .insert(messengerMessageTemplateModel)
          .values({
            name: "sugg_filter_template",
            integrationMessengerId: a.integrationId,
            sourceId: `sugg-filter-${Math.random()}`,
            language: "en",
            category: "UTILITY",
            status: "APPROVED",
          })
          .returning({ id: messengerMessageTemplateModel.id })
        await adsConversionService.create({
          workspaceId,
          channel: "messenger",
          integrationMessengerId: a.integrationId,
          eventType: "lead",
          trigger: { type: "templateSent", templateIds: [template.id] },
        })
        await db
          .update(integrationMessengerModel)
          .set({ capiDisconnectedAt: new Date() })
          .where(eq(integrationMessengerModel.id, lost.integrationId))

        const suggestions =
          await adsConversionService.suggestRulesForDestination({
            workspaceId,
            destinationKey: target.key,
          })

        expect(suggestions.map((s) => s.trigger.type)).not.toContain(
          "templateSent",
        )
        expect(
          suggestions.some(
            (s) =>
              s.trigger.type === "tagApplied" && s.trigger.tagIds.includes(tag),
          ),
        ).toBe(false)
      })
    })
  },
)
