// @vitest-environment node

/**
 * The terminal-transition services against a real database: each terminal
 * status commits the working-table update, the `ConversionEvent` history row and
 * the `ConversionStatDirty` marker together, and a failing history write rolls
 * the status back. The fixture is committed and removed again in `afterAll`
 * (workspace deletion cascades to every table touched here).
 *
 * Opt-in like the other `__tests__/integration` suites: skipped unless
 * `DATABASE_URL` points at a reachable database that has the conversions
 * migrations applied; run with `pnpm --filter @chatbotx.io/business test:db`.
 */

import { db, eq } from "@chatbotx.io/database/client"
import { conversionEventRepository } from "@chatbotx.io/database/repositories"
import {
  adsConversionEventModel,
  conversionEventModel,
  conversionStatDirtyModel,
  metaCapiEventModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest"
import {
  adsConversionTerminalTransition,
  metaCapiTerminalTransition,
} from "../../src/conversions/terminal-transition"
import {
  realDatabaseUrl,
  seedInbox,
  seedMessengerIntegration,
  seedOwner,
  seedWorkspace,
} from "../helpers/conversion-seed"

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
const databaseUrl = realDatabaseUrl()

const metaTerminalStatuses = [
  "sent",
  "failed",
  "skipped_no_scope",
  "skipped_disconnected",
  "skipped_no_identity",
] as const
const adsTerminalStatuses = [
  "sent",
  "failed",
  "skipped_no_scope",
  "skipped_region",
] as const

const OCCURRED_AT = new Date("2026-12-02T23:30:00.000Z")

describe.skipIf(!databaseUrl)("conversion terminal transitions", () => {
  let ownerId: string
  let workspaceId: string
  let inboxId: string
  let integrationId: string

  // An offline event needs no contact inbox, so the fixture stays small.
  const insertMetaEvent = async (sourceKey: string): Promise<string> => {
    const [row] = await db
      .insert(metaCapiEventModel)
      .values({
        workspaceId,
        channel: "messenger",
        integrationId,
        contactInboxId: null,
        eventName: "Purchase",
        actionSource: "physical_store",
        userData: { em: ["hashed-email"] },
        source: "offline",
        sourceKey,
        occurredAt: OCCURRED_AT,
        capiStatus: "sending",
        claimToken: "token-1",
        claimedAt: new Date(),
      })
      .returning({ id: metaCapiEventModel.id })
    return row.id
  }

  const insertAdsEvent = async (sourceEventId: string): Promise<string> => {
    const [row] = await db
      .insert(adsConversionEventModel)
      .values({
        workspaceId,
        channel: "messenger",
        integrationMessengerId: integrationId,
        source: "rule",
        eventType: "lead",
        occurredAt: OCCURRED_AT,
        sourceEventId,
        capiStatus: "pending",
      })
      .returning({ id: adsConversionEventModel.id })
    return row.id
  }

  const historyRows = (id: string) =>
    db
      .select()
      .from(conversionEventModel)
      .where(eq(conversionEventModel.id, id))

  const dirtyDays = () =>
    db
      .select()
      .from(conversionStatDirtyModel)
      .where(eq(conversionStatDirtyModel.workspaceId, workspaceId))

  const clearHistory = async () => {
    await db
      .delete(conversionStatDirtyModel)
      .where(eq(conversionStatDirtyModel.workspaceId, workspaceId))
  }

  beforeAll(async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    ownerId = await seedOwner(db, `terminal-transition-${suffix}@example.test`)
    workspaceId = await seedWorkspace(db, {
      name: "terminal-transition",
      ownerId,
      timezone: "Asia/Kathmandu",
    })
    inboxId = await seedInbox(db, {
      name: "terminal-transition",
      channel: "webchat",
      sourceId: `terminal-transition-${suffix}`,
      workspaceId,
    })
    integrationId = await seedMessengerIntegration(db, {
      pageId: `page-${suffix}`,
      name: "terminal-transition",
      workspaceId,
      inboxId,
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await clearHistory()
  })

  afterAll(async () => {
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    await db.delete(userModel).where(eq(userModel.id, ownerId))
  })

  describe("metaCapiTerminalTransition", () => {
    test.each(
      metaTerminalStatuses,
    )("%s commits the status, the history row and the day marker", async (to) => {
      const id = await insertMetaEvent(`tt-meta-ok-${to}-${Math.random()}`)

      await metaCapiTerminalTransition({
        id,
        workspaceId,
        claimToken: "token-1",
        to,
      })

      const [history] = await historyRows(`mc_${id}`)
      expect(history).toMatchObject({
        originStore: "metaCapi",
        originId: id,
        destinationKey: `meta:messenger:${inboxId}`,
        matchedAs: "inStore",
      })
      // 23:30 UTC is already the next day in Asia/Kathmandu (+05:45).
      expect((await dirtyDays()).map((day) => day.localDate)).toEqual([
        "2026-12-03",
      ])
    })

    test.each(
      metaTerminalStatuses,
    )("%s rolls the status back when the history write fails", async (to) => {
      const id = await insertMetaEvent(`tt-meta-rb-${to}-${Math.random()}`)
      vi.spyOn(conversionEventRepository, "recordTerminal").mockRejectedValue(
        new Error("history down"),
      )

      await expect(
        metaCapiTerminalTransition({
          id,
          workspaceId,
          claimToken: "token-1",
          to,
        }),
      ).rejects.toThrow("history down")

      const [working] = await db
        .select({ status: metaCapiEventModel.capiStatus })
        .from(metaCapiEventModel)
        .where(eq(metaCapiEventModel.id, id))
      expect(working.status).toBe("sending")
      expect(await historyRows(`mc_${id}`)).toHaveLength(0)
      expect(await dirtyDays()).toHaveLength(0)
    })

    test("a lost lease writes nothing", async () => {
      const id = await insertMetaEvent(`tt-meta-lost-${Math.random()}`)

      const result = await metaCapiTerminalTransition({
        id,
        workspaceId,
        claimToken: "another-token",
        to: "sent",
      })

      expect(result).toBeNull()
      expect(await historyRows(`mc_${id}`)).toHaveLength(0)
      expect(await dirtyDays()).toHaveLength(0)
    })
  })

  describe("adsConversionTerminalTransition", () => {
    test.each(
      adsTerminalStatuses,
    )("%s commits the status, the history row and the day marker", async (to) => {
      const id = await insertAdsEvent(`tt-ads-ok-${to}-${Math.random()}`)

      await adsConversionTerminalTransition({
        id,
        workspaceId,
        from: "pending",
        to,
      })

      const [history] = await historyRows(`ac_${id}`)
      expect(history).toMatchObject({
        originStore: "adsConversion",
        destinationKey: `meta:messenger:${inboxId}`,
      })
      expect(await dirtyDays()).toHaveLength(1)
    })

    test.each(
      adsTerminalStatuses,
    )("%s rolls the status back when the history write fails", async (to) => {
      const id = await insertAdsEvent(`tt-ads-rb-${to}-${Math.random()}`)
      vi.spyOn(conversionEventRepository, "recordTerminal").mockRejectedValue(
        new Error("history down"),
      )

      await expect(
        adsConversionTerminalTransition({
          id,
          workspaceId,
          from: "pending",
          to,
        }),
      ).rejects.toThrow("history down")

      const [working] = await db
        .select({ status: adsConversionEventModel.capiStatus })
        .from(adsConversionEventModel)
        .where(eq(adsConversionEventModel.id, id))
      expect(working.status).toBe("pending")
      expect(await historyRows(`ac_${id}`)).toHaveLength(0)
    })

    test("a second terminal write finds no pending row and writes nothing", async () => {
      const id = await insertAdsEvent(`tt-ads-twice-${Math.random()}`)
      await adsConversionTerminalTransition({
        id,
        workspaceId,
        from: "pending",
        to: "sent",
      })
      await clearHistory()

      const second = await adsConversionTerminalTransition({
        id,
        workspaceId,
        from: "pending",
        to: "failed",
      })

      expect(second).toBeNull()
      expect(await dirtyDays()).toHaveLength(0)
    })
  })
})
