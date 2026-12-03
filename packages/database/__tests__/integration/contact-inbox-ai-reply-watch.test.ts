// @vitest-environment node

/**
 * `contactInboxAiReplyWatchRepository` and the provenance / recovery columns of
 * `applyThreadControlTransition` against a real Postgres: the compare-and-set
 * transitions (arm, clear, settle) under a lost race, the generation bump, the
 * keyset pages, the 7 day retention batch, the inferred-label clear and the
 * workspace scoping. Needs the `temporary_file_and_thread_recovery`
 * and `contact_inbox_ai_reply_watch_index` migrations applied, which is why it
 * cannot run before the migration is applied.
 *
 * Every test seeds its own fixture inside a transaction that is always rolled
 * back. Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/database test:db`.
 */

import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-postgres"
import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { relations } from "../../src/relations"
import { contactInboxAiReplyWatchRepository as watch } from "../../src/repositories/contact-inbox/ai-reply-watch"
import { contactInboxRepository } from "../../src/repositories/contact-inbox/repository"
import { integrationWhatsappRepository as repository } from "../../src/repositories/integration-whatsapp/repository"
// biome-ignore lint/performance/noNamespaceImport: mirrors how src/client.ts builds the db
import * as schema from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()
const T0 = new Date("2026-12-01T12:00:00.000Z")
const MIN = 60_000
const DAY = 86_400_000
const at = (offsetMs: number) => new Date(T0.getTime() + offsetMs)

/** Thrown at the end of a fixture transaction so it never commits. */
class RollbackSignal extends Error {}

const createDatabase = (client: Client) =>
  drizzle({ client, schema, relations })

const withRolledBackTransaction = async (
  db: ReturnType<typeof createDatabase>,
  fn: (tx: DatabaseClient) => Promise<void>,
): Promise<void> => {
  try {
    await db.transaction(async (tx) => {
      await fn(tx)
      throw new RollbackSignal()
    })
  } catch (error) {
    if (!(error instanceof RollbackSignal)) {
      throw error
    }
  }
}

type Fixture = {
  workspaceId: string
  otherWorkspaceId: string
  inboxId: string
  contactInboxIds: string[]
}

let sequence = 0

const seedWorkspace = async (tx: DatabaseClient, label: string) => {
  const [owner] = await tx
    .insert(schema.userModel)
    .values({ email: `rw-${label}-${Date.now()}-${++sequence}@example.test` })
    .returning({ id: schema.userModel.id })
  const [workspace] = await tx
    .insert(schema.workspaceModel)
    .values({ name: `rw-${label}`, ownerId: owner.id })
    .returning({ id: schema.workspaceModel.id })
  return workspace.id
}

const seedFixture = async (
  tx: DatabaseClient,
  contactInboxCount = 1,
): Promise<Fixture> => {
  const workspaceId = await seedWorkspace(tx, "a")
  const otherWorkspaceId = await seedWorkspace(tx, "b")
  const [inbox] = await tx
    .insert(schema.inboxModel)
    .values({
      name: "rw-inbox",
      channel: "whatsapp",
      sourceId: `rw-phone-${Date.now()}-${++sequence}`,
      workspaceId,
    })
    .returning({ id: schema.inboxModel.id })
  const contactInboxIds: string[] = []
  for (let index = 0; index < contactInboxCount; index += 1) {
    const [contact] = await tx
      .insert(schema.contactModel)
      .values({ workspaceId })
      .returning({ id: schema.contactModel.id })
    const [contactInbox] = await tx
      .insert(schema.contactInboxModel)
      .values({
        originalContactId: contact.id,
        contactId: contact.id,
        inboxId: inbox.id,
        channel: "whatsapp",
        source: "whatsapp",
        sourceId: `rw-wa-${Date.now()}-${++sequence}`,
      })
      .returning({ id: schema.contactInboxModel.id })
    contactInboxIds.push(contactInbox.id)
  }
  return { workspaceId, otherWorkspaceId, inboxId: inbox.id, contactInboxIds }
}

const readWatch = async (tx: DatabaseClient, id: string) =>
  await tx.query.contactInboxModel.findFirst({
    where: { id },
    columns: {
      aiReplyWatchOutcome: true,
      aiReplyWatchSince: true,
      aiReplyWatchMessageId: true,
      aiReplyWatchGeneration: true,
    },
  })

const armFirst = (
  tx: DatabaseClient,
  fixture: Fixture,
  expected = null as number | null,
  since = T0,
) =>
  watch.arm(
    {
      id: fixture.contactInboxIds[0],
      workspaceId: fixture.workspaceId,
      expectedGeneration: expected,
      since,
      messageId: "900",
    },
    tx,
  )

const setWatch = (
  tx: DatabaseClient,
  id: string,
  values: Partial<typeof schema.contactInboxModel.$inferInsert>,
) =>
  tx
    .update(schema.contactInboxModel)
    .set(values)
    .where(eq(schema.contactInboxModel.id, id))

describe.skipIf(!databaseUrl)(
  "contactInboxAiReplyWatchRepository against Postgres",
  () => {
    let client: Client

    beforeAll(async () => {
      client = new Client({ connectionString: databaseUrl as string })
      await client.connect()
    })

    afterAll(async () => {
      await client.end()
    })

    const run = (
      fn: (tx: DatabaseClient, fixture: Fixture) => Promise<void>,
      contactInboxCount = 1,
    ) =>
      withRolledBackTransaction(createDatabase(client), async (tx) => {
        await fn(tx, await seedFixture(tx, contactInboxCount))
      })

    test("arm starts pending at generation 1 and a second arm of the same generation loses", () =>
      run(async (tx, fixture) => {
        const first = await armFirst(tx, fixture)
        expect(first).toMatchObject({
          aiReplyWatchOutcome: "pending",
          aiReplyWatchGeneration: 1,
          aiReplyWatchMessageId: "900",
        })
        expect(await armFirst(tx, fixture)).toBeNull()
      }))

    test("a pending watch is never re-armed, even with the right generation", () =>
      run(async (tx, fixture) => {
        await armFirst(tx, fixture)
        expect(await armFirst(tx, fixture, 1)).toBeNull()
      }))

    test.each([
      "autoTaken",
      "flagged",
    ] as const)("a settled %s watch re-arms with the generation it read, and a stale read loses", (outcome) =>
      run(async (tx, fixture) => {
        await armFirst(tx, fixture)
        await setWatch(tx, fixture.contactInboxIds[0], {
          aiReplyWatchOutcome: outcome,
        })
        expect(await armFirst(tx, fixture, 0)).toBeNull()
        const again = await armFirst(tx, fixture, 1, at(10 * MIN))
        expect(again).toMatchObject({
          aiReplyWatchOutcome: "pending",
          aiReplyWatchGeneration: 2,
        })
      }))

    test("a reply keeps its time on the cleared row, so a message at or before it (a duplicate) cannot arm; a later one can", () =>
      run(async (tx, fixture) => {
        await armFirst(tx, fixture)
        const scope = {
          id: fixture.contactInboxIds[0],
          workspaceId: fixture.workspaceId,
        }
        const cleared = await watch.clear(
          {
            ...scope,
            fromOutcomes: ["pending"],
            repliedAfterSince: at(MIN),
            keepSinceAs: at(MIN),
          },
          tx,
        )
        expect(cleared).toMatchObject({
          aiReplyWatchOutcome: null,
          aiReplyWatchSince: at(MIN),
        })
        expect(await armFirst(tx, fixture, 2, T0)).toBeNull()
        expect(await armFirst(tx, fixture, 2, at(MIN))).toBeNull()
        expect(await armFirst(tx, fixture, 2, at(2 * MIN))).toMatchObject({
          aiReplyWatchOutcome: "pending",
          aiReplyWatchGeneration: 3,
        })
      }))

    test("a reply that came before any watch is remembered, moves only forward, and blocks the message it answered", () =>
      run(async (tx, fixture) => {
        const scope = {
          id: fixture.contactInboxIds[0],
          workspaceId: fixture.workspaceId,
        }
        await watch.recordReply({ ...scope, repliedAt: at(MIN) }, tx)
        await watch.recordReply({ ...scope, repliedAt: T0 }, tx)
        expect(await armFirst(tx, fixture, null, T0)).toBeNull()
        expect(await armFirst(tx, fixture, null, at(2 * MIN))).toMatchObject({
          aiReplyWatchOutcome: "pending",
        })
      }))

    test("a reply applied after a watch armed since it was read (the echo/arm race) clears that watch in the same statement", () =>
      run(async (tx, fixture) => {
        const scope = {
          id: fixture.contactInboxIds[0],
          workspaceId: fixture.workspaceId,
        }
        // The echo read the row with no watch; the customer message armed one before its write.
        await armFirst(tx, fixture)
        const applied = await watch.recordReply(
          { ...scope, repliedAt: at(MIN) },
          tx,
        )
        expect(applied).toMatchObject({
          aiReplyWatchOutcome: null,
          aiReplyWatchMessageId: null,
          aiReplyWatchGeneration: 2,
          aiReplyWatchSince: at(MIN),
        })
        // A duplicate or older echo changes nothing; the answered message cannot re-arm.
        expect(
          await watch.recordReply({ ...scope, repliedAt: at(MIN) }, tx),
        ).toBeNull()
        expect(await armFirst(tx, fixture, 2, at(MIN))).toBeNull()
      }))

    test("a reply at or before a live watch's start leaves it pending; autoTaken is never touched", () =>
      run(async (tx, fixture) => {
        const scope = {
          id: fixture.contactInboxIds[0],
          workspaceId: fixture.workspaceId,
        }
        await armFirst(tx, fixture)
        expect(
          await watch.recordReply({ ...scope, repliedAt: T0 }, tx),
        ).toBeNull()
        expect(
          await watch.recordReply({ ...scope, repliedAt: at(-MIN) }, tx),
        ).toBeNull()
        await setWatch(tx, scope.id, { aiReplyWatchOutcome: "autoTaken" })
        expect(
          await watch.recordReply({ ...scope, repliedAt: at(5 * MIN) }, tx),
        ).toBeNull()
      }))

    test("another workspace cannot arm or clear the watch", () =>
      run(async (tx, fixture) => {
        const foreign = await watch.arm(
          {
            id: fixture.contactInboxIds[0],
            workspaceId: fixture.otherWorkspaceId,
            expectedGeneration: null,
            since: T0,
            messageId: "900",
          },
          tx,
        )
        expect(foreign).toBeNull()
        await armFirst(tx, fixture)
        expect(
          await watch.clear(
            {
              id: fixture.contactInboxIds[0],
              workspaceId: fixture.otherWorkspaceId,
              fromOutcomes: ["pending"],
            },
            tx,
          ),
        ).toBeNull()
      }))

    test("a reply before or at the watch's start never clears it; a later one does, once", () =>
      run(async (tx, fixture) => {
        await armFirst(tx, fixture)
        const scope = {
          id: fixture.contactInboxIds[0],
          workspaceId: fixture.workspaceId,
          fromOutcomes: ["pending", "flagged"] as const,
        }
        expect(
          await watch.clear({ ...scope, repliedAfterSince: at(-MIN) }, tx),
        ).toBeNull()
        expect(
          await watch.clear({ ...scope, repliedAfterSince: T0 }, tx),
        ).toBeNull()
        const cleared = await watch.clear(
          { ...scope, repliedAfterSince: at(MIN) },
          tx,
        )
        expect(cleared).toMatchObject({
          aiReplyWatchOutcome: null,
          aiReplyWatchMessageId: null,
          aiReplyWatchGeneration: 2,
        })
        // A duplicate of the same reply finds nothing.
        expect(
          await watch.clear({ ...scope, repliedAfterSince: at(MIN) }, tx),
        ).toBeNull()
      }))

    test("clear never touches an autoTaken watch, and is pinned to a generation when asked", () =>
      run(async (tx, fixture) => {
        await armFirst(tx, fixture)
        const scope = {
          id: fixture.contactInboxIds[0],
          workspaceId: fixture.workspaceId,
        }
        expect(
          await watch.clear(
            { ...scope, fromOutcomes: ["pending"], expectedGeneration: 7 },
            tx,
          ),
        ).toBeNull()
        await setWatch(tx, scope.id, { aiReplyWatchOutcome: "autoTaken" })
        expect(
          await watch.clear(
            { ...scope, fromOutcomes: ["pending", "flagged"] },
            tx,
          ),
        ).toBeNull()
        expect((await readWatch(tx, scope.id))?.aiReplyWatchOutcome).toBe(
          "autoTaken",
        )
      }))

    test("settle applies once, only to the pending watch of its generation, and keeps the generation", () =>
      run(async (tx, fixture) => {
        await armFirst(tx, fixture)
        const scope = {
          id: fixture.contactInboxIds[0],
          workspaceId: fixture.workspaceId,
        }
        expect(
          await watch.settle(
            { ...scope, expectedGeneration: 9, outcome: "flagged" },
            tx,
          ),
        ).toBeNull()
        const settled = await watch.settle(
          { ...scope, expectedGeneration: 1, outcome: "autoTaken" },
          tx,
        )
        expect(settled).toMatchObject({
          aiReplyWatchOutcome: "autoTaken",
          aiReplyWatchGeneration: 1,
        })
        // A late flagged settle after the take lost the race.
        expect(
          await watch.settle(
            { ...scope, expectedGeneration: 1, outcome: "flagged" },
            tx,
          ),
        ).toBeNull()
      }))

    test("counts per outcome ignore autoTaken rows older than the window", () =>
      run(async (tx, fixture) => {
        const [a, b, c] = fixture.contactInboxIds
        await setWatch(tx, a, {
          aiReplyWatchOutcome: "pending",
          aiReplyWatchSince: T0,
        })
        await setWatch(tx, b, {
          aiReplyWatchOutcome: "autoTaken",
          aiReplyWatchSince: at(-8 * DAY),
        })
        await setWatch(tx, c, {
          aiReplyWatchOutcome: "autoTaken",
          aiReplyWatchSince: at(-DAY),
        })
        expect(
          await watch.countByOutcome(
            {
              workspaceId: fixture.workspaceId,
              inboxId: fixture.inboxId,
              autoTakenSince: at(-7 * DAY),
            },
            tx,
          ),
        ).toEqual({ pending: 1, autoTaken: 1, flagged: 0 })
      }, 3))

    test("pages are keyset-ordered by id and never repeat a row", () =>
      run(async (tx, fixture) => {
        for (const id of fixture.contactInboxIds) {
          await setWatch(tx, id, {
            aiReplyWatchOutcome: "flagged",
            aiReplyWatchSince: T0,
          })
        }
        const input = {
          workspaceId: fixture.workspaceId,
          inboxId: fixture.inboxId,
          outcomes: ["flagged"] as const,
          autoTakenSince: at(-7 * DAY),
          limit: 2,
        }
        const first = await watch.listByOutcome(input, tx)
        const second = await watch.listByOutcome(
          { ...input, afterId: first.at(-1)?.id },
          tx,
        )
        const ids = [...first, ...second].map((row) => row.id)
        expect(ids).toEqual(fixture.contactInboxIds)
        expect(first).toHaveLength(2)
        expect(second).toHaveLength(1)
      }, 3))

    test("the stale-pending listing returns only pending rows armed before the cutoff", () =>
      run(async (tx, fixture) => {
        const [a, b, c] = fixture.contactInboxIds
        await setWatch(tx, a, {
          aiReplyWatchOutcome: "pending",
          aiReplyWatchSince: at(-10 * MIN),
        })
        await setWatch(tx, b, {
          aiReplyWatchOutcome: "pending",
          aiReplyWatchSince: at(-MIN),
        })
        await setWatch(tx, c, {
          aiReplyWatchOutcome: "flagged",
          aiReplyWatchSince: at(-10 * MIN),
        })
        const rows = await watch.listStalePending(
          { armedBefore: at(-6 * MIN), limit: 10 },
          tx,
        )
        expect(rows.map((row) => row.id)).toContain(a)
        expect(rows.map((row) => row.id)).not.toContain(b)
        expect(rows.map((row) => row.id)).not.toContain(c)
      }, 3))

    test("retention clears only autoTaken watches older than the cutoff, a bounded batch at a time", () =>
      run(async (tx, fixture) => {
        const [a, b, c] = fixture.contactInboxIds
        await setWatch(tx, a, {
          aiReplyWatchOutcome: "autoTaken",
          aiReplyWatchSince: at(-8 * DAY),
          aiReplyWatchGeneration: 1,
        })
        await setWatch(tx, b, {
          aiReplyWatchOutcome: "autoTaken",
          aiReplyWatchSince: at(-DAY),
          aiReplyWatchGeneration: 1,
        })
        await setWatch(tx, c, {
          aiReplyWatchOutcome: "flagged",
          aiReplyWatchSince: at(-30 * DAY),
          aiReplyWatchGeneration: 1,
        })
        const cleared = await watch.clearExpiredAutoTaken(
          { startedBefore: at(-7 * DAY), limit: 10 },
          tx,
        )
        expect(cleared).toBeGreaterThanOrEqual(1)
        expect(await readWatch(tx, a)).toMatchObject({
          aiReplyWatchOutcome: null,
          aiReplyWatchGeneration: 2,
        })
        expect((await readWatch(tx, b))?.aiReplyWatchOutcome).toBe("autoTaken")
        expect((await readWatch(tx, c))?.aiReplyWatchOutcome).toBe("flagged")
      }, 3))

    test("inferred owner labels are forgotten; proven ones and other inboxes' are not", () =>
      run(async (tx, fixture) => {
        const [inferred, proven, plainUnknown] = fixture.contactInboxIds
        const standbyAi = {
          threadControlState: "standby" as const,
          threadOwnerRole: "ai_agent" as const,
        }
        await setWatch(tx, inferred, {
          ...standbyAi,
          threadOwnerRoleSource: "inferredLiveEveryone",
          threadOwnerRoleObservedAt: T0,
        })
        await setWatch(tx, proven, {
          ...standbyAi,
          threadOwnerRoleSource: "metaEvent",
          threadOwnerRoleObservedAt: T0,
        })
        const cleared = await watch.clearInferredOwnerLabels(
          {
            workspaceId: fixture.workspaceId,
            inboxId: fixture.inboxId,
            limit: 10,
          },
          tx,
        )
        expect(cleared).toEqual([inferred])
        const read = (id: string) =>
          tx.query.contactInboxModel.findFirst({
            where: { id },
            columns: {
              threadOwnerRole: true,
              threadOwnerRoleSource: true,
              threadControlState: true,
            },
          })
        expect(await read(inferred)).toEqual({
          threadOwnerRole: null,
          threadOwnerRoleSource: null,
          threadControlState: "standby",
        })
        expect((await read(proven))?.threadOwnerRole).toBe("ai_agent")
        expect((await read(plainUnknown))?.threadOwnerRole).toBeNull()
        // Another workspace clears nothing.
        expect(
          await watch.clearInferredOwnerLabels(
            {
              workspaceId: fixture.otherWorkspaceId,
              inboxId: fixture.inboxId,
              limit: 10,
            },
            tx,
          ),
        ).toEqual([])
      }, 3))

    test("a transition stores the label's provenance and recovery in the same guarded write, and a stale one stores neither", () =>
      run(async (tx, fixture) => {
        const id = fixture.contactInboxIds[0]
        const base = { id, workspaceId: fixture.workspaceId }
        const taken = await contactInboxRepository.applyThreadControlTransition(
          {
            ...base,
            event: "controlTaken",
            ownerRole: "utility",
            ownerRoleProvenance: { source: "metaEvent", observedAt: T0 },
            occurredAt: T0,
          },
          tx,
        )
        expect(taken).toMatchObject({
          threadOwnerRole: "utility",
          threadOwnerRoleSource: "metaEvent",
        })
        expect(taken?.threadOwnerRoleObservedAt?.getTime()).toBe(T0.getTime())

        const stale = await contactInboxRepository.applyThreadControlTransition(
          {
            ...base,
            event: "standbyReceived",
            ownerRole: "ai_agent",
            ownerRoleProvenance: {
              source: "inferredLiveEveryone",
              observedAt: at(-MIN),
            },
            occurredAt: at(-MIN),
          },
          tx,
        )
        expect(stale).toBeNull()
        const kept = await tx.query.contactInboxModel.findFirst({
          where: { id },
          columns: { threadOwnerRole: true, threadOwnerRoleSource: true },
        })
        expect(kept).toEqual({
          threadOwnerRole: "utility",
          threadOwnerRoleSource: "metaEvent",
        })

        const auto = await contactInboxRepository.applyThreadControlTransition(
          {
            ...base,
            event: "taken",
            ownerRole: null,
            recovery: {
              recoveryReason: "agentOff",
              takenThreadControlUpdatedAt: null,
            },
            occurredAt: at(MIN),
          },
          tx,
        )
        expect(auto?.threadRecovery).toEqual({
          recoveryReason: "agentOff",
          takenThreadControlUpdatedAt: null,
        })
        const human = await contactInboxRepository.applyThreadControlTransition(
          {
            ...base,
            event: "released",
            ownerRole: null,
            occurredAt: at(2 * MIN),
          },
          tx,
        )
        expect(human?.threadRecovery).toBeNull()
      }))

    test("routing roles: an older snapshot written after a newer failure keeps that failure; a newer snapshot drops it", () =>
      run(async (tx, fixture) => {
        const [integration] = await tx
          .insert(schema.integrationWhatsappModel)
          .values({
            auth: {},
            phoneNumberId: `rw-pn-${Date.now()}-${++sequence}`,
            wabaId: "rw-waba",
            businessId: "rw-business",
            name: "rw-wa",
            workspaceId: fixture.workspaceId,
            inboxId: fixture.inboxId,
          })
          .returning({ id: schema.integrationWhatsappModel.id })
        const ref = { id: integration.id, workspaceId: fixture.workspaceId }
        const snapshot = (checkedAt: Date) => ({
          enabled: true,
          roles: ["calls"],
          isStandby: true,
          checkedAt: checkedAt.toISOString(),
        })
        const read = async () =>
          (
            await tx.query.integrationWhatsappModel.findFirst({
              where: { id: integration.id },
              columns: { routingRoles: true },
            })
          )?.routingRoles

        await repository.updateRoutingRolesIfNewer(
          { ...ref, routingRoles: snapshot(at(-10 * MIN)) },
          tx,
        )
        await repository.markRoutingRolesSyncFailed(
          { ...ref, failedAt: at(-MIN).toISOString() },
          tx,
        )
        // A snapshot whose lookup started before the failure.
        await repository.updateRoutingRolesIfNewer(
          { ...ref, routingRoles: snapshot(at(-5 * MIN)) },
          tx,
        )
        expect(await read()).toMatchObject({
          checkedAt: at(-5 * MIN).toISOString(),
          lastSyncFailedAt: at(-MIN).toISOString(),
        })
        // A snapshot obtained after the failure replaces the whole value.
        await repository.updateRoutingRolesIfNewer(
          { ...ref, routingRoles: snapshot(at(MIN)) },
          tx,
        )
        const fresh = await read()
        expect(fresh?.checkedAt).toBe(at(MIN).toISOString())
        expect(fresh).not.toHaveProperty("lastSyncFailedAt")
      }))
  },
)
