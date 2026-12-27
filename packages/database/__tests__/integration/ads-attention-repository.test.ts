// @vitest-environment node

/**
 * Attention items, their outbox, waiting changes and per-account state
 * (Stage 2 PR 2, design B) against a real PostgreSQL: one outbox row per
 * real transition (a retry adds none), a reopen is a new episode, writes are
 * ordered by the revision allocated under the account's gate (never by
 * time, so equal or rolled-back clocks change nothing), concurrent writes of
 * one account-level item make one row, retention never deletes an
 * undispatched event, health work keeps its earliest mark, and an account's
 * deletion drains its changes before its items. Skipped unless
 * `DATABASE_URL` points at a database with the `AdsAttention*` tables.
 */

import { and, asc, eq } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import type { DatabaseClient } from "../../src/client"
import { db } from "../../src/client"
import { ADS_ATTENTION_ACCOUNT_SUBJECT } from "../../src/partials"
import {
  type AdsAttentionAccountKey,
  adsAttentionGateRepository,
  adsAttentionRepository as attention,
} from "../../src/repositories/ads-attention"
// biome-ignore lint/performance/noNamespaceImport: the checks read several tables
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const T0 = new Date("2026-12-01T10:00:00Z")
const minutes = (count: number) => new Date(T0.getTime() + count * 60_000)

const accountKeyOf = (workspaceId: string): AdsAttentionAccountKey => ({
  workspaceId,
  network: "meta",
  adAccountKey: "act_1",
})

const accountItem = (workspaceId: string) => ({
  ...accountKeyOf(workspaceId),
  subjectKey: ADS_ATTENTION_ACCOUNT_SUBJECT,
  kind: "accountUnavailable" as const,
})

const itemsOf = (tx: DatabaseClient, workspaceId: string) =>
  tx
    .select()
    .from(schema.adsAttentionItemModel)
    .where(eq(schema.adsAttentionItemModel.workspaceId, workspaceId))
    .orderBy(asc(schema.adsAttentionItemModel.subjectKey))

const eventsOf = (tx: DatabaseClient, workspaceId: string) =>
  tx
    .select()
    .from(schema.adsAttentionEventModel)
    .where(eq(schema.adsAttentionEventModel.workspaceId, workspaceId))
    .orderBy(asc(schema.adsAttentionEventModel.itemRevision))

const seed = (tx: DatabaseClient) =>
  seedOwnerWorkspace(tx, {
    prefix: "ads-attention",
    suffix: crypto.randomUUID(),
  })

/** A failing then healthy write of the account item, each with a fresh revision (as the writers do, under the gate). */
const writeFailing = async (
  tx: DatabaseClient,
  workspaceId: string,
  observedAt: Date,
  reasonCode: string | null = "2",
) =>
  attention.observeFailing(
    {
      ...accountItem(workspaceId),
      revision: await attention.allocateRevisions(
        accountKeyOf(workspaceId),
        1,
        tx,
      ),
      observedAt,
      source: "healthScanner",
      reasonCode,
    },
    tx,
  )

const writeHealthy = async (
  tx: DatabaseClient,
  workspaceId: string,
  observedAt: Date,
) =>
  attention.observeHealthy(
    {
      ...accountItem(workspaceId),
      revision: await attention.allocateRevisions(
        accountKeyOf(workspaceId),
        1,
        tx,
      ),
      observedAt,
      source: "healthScanner",
    },
    tx,
  )

describe.skipIf(!realDatabaseUrl())("ads attention repository", () => {
  test("a failing verdict opens once (one event); the same reason again writes nothing, a new reason refreshes without an event", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seed(tx)
      expect(await writeFailing(tx, workspaceId, minutes(0))).toBe(true)
      expect(await writeFailing(tx, workspaceId, minutes(1))).toBe(false)
      expect(await writeFailing(tx, workspaceId, minutes(2), "7")).toBe(false)
      const [item] = await itemsOf(tx, workspaceId)
      expect(item).toMatchObject({ state: "open", reasonCode: "7" })
      expect(
        (await eventsOf(tx, workspaceId)).map((e) => e.transition),
      ).toEqual(["opened"])
    })
  })

  test("resolve then reopen is a new episode; every event carries the item's revision in write order", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seed(tx)
      await writeFailing(tx, workspaceId, minutes(0))
      expect(await writeHealthy(tx, workspaceId, minutes(1))).toBe(true)
      expect(await writeHealthy(tx, workspaceId, minutes(2))).toBe(false)
      await writeFailing(tx, workspaceId, minutes(3))
      const events = await eventsOf(tx, workspaceId)
      expect(events.map((event) => event.transition)).toEqual([
        "opened",
        "resolved",
        "opened",
      ])
      expect(events[0]?.episodeId).toBe(events[1]?.episodeId)
      expect(events[2]?.episodeId).not.toBe(events[0]?.episodeId)
      const revisions = events.map((event) => event.itemRevision)
      expect([...revisions].sort((a, b) => a - b)).toEqual(revisions)
    })
  })

  test("time is metadata only: a write observed at an equal or EARLIER time still applies in revision order (clock skew or rollback)", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seed(tx)
      await writeFailing(tx, workspaceId, minutes(10))
      expect(await writeHealthy(tx, workspaceId, minutes(10))).toBe(true)
      expect(await writeFailing(tx, workspaceId, minutes(5))).toBe(true)
      const [item] = await itemsOf(tx, workspaceId)
      expect(item?.state).toBe("open")
      expect((await eventsOf(tx, workspaceId)).length).toBe(3)
    })
  })

  test("a healthy verdict for a subject with no item writes nothing", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seed(tx)
      expect(await writeHealthy(tx, workspaceId, minutes(0))).toBe(false)
      expect(await itemsOf(tx, workspaceId)).toEqual([])
    })
  })

  test("concurrent first writes of one account-level item, each under the gate, make one row and one event", async () => {
    const { workspaceId, ownerId } = await seed(db)
    try {
      const results = await Promise.all(
        [0, 1, 2, 3].map(() =>
          db.transaction(async (tx) => {
            await adsAttentionGateRepository.lockAccountGates(
              [accountKeyOf(workspaceId)],
              tx,
            )
            return await writeFailing(tx, workspaceId, minutes(0))
          }),
        ),
      )
      expect(results.filter(Boolean)).toHaveLength(1)
      expect(await itemsOf(db, workspaceId)).toHaveLength(1)
      expect(await eventsOf(db, workspaceId)).toHaveLength(1)
    } finally {
      await db
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, workspaceId))
      await db.delete(schema.userModel).where(eq(schema.userModel.id, ownerId))
    }
  })

  test("a held gate: another session cannot try-lock it, and gets it once the holder commits; a workspace being purged is reported", async () => {
    // Committed (the other session must see the workspace for its purge fence); removed at the end.
    const { workspaceId, ownerId } = await db.transaction((tx) => seed(tx))
    const key = accountKeyOf(workspaceId)
    try {
      const holderReleased = Promise.withResolvers<void>()
      const holding = Promise.withResolvers<void>()
      const holder = db.transaction(async (tx) => {
        expect(
          await adsAttentionGateRepository.lockAccountGates([key], tx),
        ).toBe(true)
        holding.resolve()
        await holderReleased.promise
      })
      await holding.promise
      expect(
        await db.transaction((tx) =>
          adsAttentionGateRepository.tryLockAccountGate(key, tx),
        ),
      ).toBe("busy")
      holderReleased.resolve()
      await holder
      expect(
        await db.transaction((tx) =>
          adsAttentionGateRepository.tryLockAccountGate(key, tx),
        ),
      ).toBe("locked")
      await db
        .update(schema.workspaceModel)
        .set({ purgeStartedAt: new Date() })
        .where(eq(schema.workspaceModel.id, workspaceId))
      expect(
        await db.transaction((tx) =>
          adsAttentionGateRepository.tryLockAccountGate(key, tx),
        ),
      ).toBe("purging")
      expect(
        await db.transaction((tx) =>
          adsAttentionGateRepository.lockAccountGates([key], tx),
        ),
      ).toBe(false)
    } finally {
      await db
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, workspaceId))
      await db.delete(schema.userModel).where(eq(schema.userModel.id, ownerId))
    }
  })

  test("waiting changes: pending subjects are found by key, taken in revision order, deleted once applied", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seed(tx)
      const key = accountKeyOf(workspaceId)
      const first = await attention.allocateRevisions(key, 2, tx)
      await attention.insertChanges(
        key,
        [
          {
            subjectKey: "ad:2",
            kind: "rejected",
            verdict: "healthy",
            reasonCode: null,
            revision: first + 1,
            observedAt: minutes(0),
          },
          {
            subjectKey: "ad:1",
            kind: "rejected",
            verdict: "failing",
            reasonCode: "DISAPPROVED",
            revision: first,
            observedAt: minutes(0),
          },
        ],
        tx,
      )
      expect(
        await attention.listPendingChangeSubjects(key, ["ad:1", "ad:9"], tx),
      ).toEqual([{ subjectKey: "ad:1", kind: "rejected" }])
      const taken = await attention.takeChanges(key, 10, tx)
      expect(taken.map((change) => change.subjectKey)).toEqual(["ad:1", "ad:2"])
      await attention.deleteChanges(
        taken.map((change) => change.id),
        tx,
      )
      expect(await attention.takeChanges(key, 10, tx)).toEqual([])
    })
  })

  test("health work keeps its earliest mark; the due scan lists it; a deferral moves only a still-due check", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seed(tx)
      const key = accountKeyOf(workspaceId)
      // The same account twice in one call (discovery's stored and listed accounts overlap): one row, no error.
      await attention.markHealthCheckDue([key, { ...key }], minutes(10), tx)
      await attention.markHealthCheckDue([key], minutes(5), tx)
      await attention.markHealthCheckDue([key], minutes(20), tx)
      expect(await attention.lockHealthCheckDueAt(key, tx)).toEqual(minutes(5))
      const due = await attention.listDueHealthChecks(
        { now: minutes(6), limit: 1000 },
        tx,
      )
      expect(due).toContainEqual(key)
      await attention.deferHealthCheck(
        { ...key, now: minutes(4), dueAt: minutes(30) },
        tx,
      )
      expect(await attention.lockHealthCheckDueAt(key, tx)).toEqual(minutes(5))
      await attention.deferHealthCheck(
        { ...key, now: minutes(6), dueAt: minutes(30) },
        tx,
      )
      expect(await attention.lockHealthCheckDueAt(key, tx)).toEqual(minutes(30))
    })
  })

  test("billing contributions are stored per writer: one never overwrites the other", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seed(tx)
      const key = accountKeyOf(workspaceId)
      await attention.recordBillingContribution(
        { ...key, source: "discovery", verdict: "failing", reasonCode: "3" },
        tx,
      )
      const contributions = await attention.recordBillingContribution(
        { ...key, source: "inventory", verdict: "healthy", reasonCode: null },
        tx,
      )
      expect(contributions).toEqual({
        discoveryBillingVerdict: "failing",
        discoveryBillingReasonCode: "3",
        inventoryBillingVerdict: "healthy",
        inventoryBillingReasonCode: null,
      })
    })
  })

  test("an account's deletion drains its waiting changes first, then resolves its open items with events, slice by slice; its revision counter stays", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seed(tx)
      const key = accountKeyOf(workspaceId)
      await writeFailing(tx, workspaceId, minutes(0))
      const first = await attention.allocateRevisions(key, 3, tx)
      await attention.insertChanges(
        key,
        [0, 1, 2].map((index) => ({
          subjectKey: `ad:${index}`,
          kind: "rejected" as const,
          verdict: "failing" as const,
          reasonCode: "DISAPPROVED",
          revision: first + index,
          observedAt: minutes(0),
        })),
        tx,
      )
      await attention.recordBillingContribution(
        { ...key, source: "discovery", verdict: "failing", reasonCode: "3" },
        tx,
      )
      const drainInput = { ...key, limit: 2, now: minutes(5) }
      expect(await attention.drainAccountSlice(drainInput, tx)).toBe(false)
      expect(await attention.drainAccountSlice(drainInput, tx)).toBe(true)
      expect(await attention.takeChanges(key, 10, tx)).toEqual([])
      expect(
        (await itemsOf(tx, workspaceId)).map((item) => item.state),
      ).toEqual(["resolved"])
      expect(
        (await eventsOf(tx, workspaceId)).map((e) => e.transition),
      ).toEqual(["opened", "resolved"])
      const [account] = await tx
        .select()
        .from(schema.adsAttentionAccountModel)
        .where(
          and(
            eq(schema.adsAttentionAccountModel.workspaceId, workspaceId),
            eq(schema.adsAttentionAccountModel.adAccountKey, "act_1"),
          ),
        )
      expect(account).toMatchObject({
        discoveryBillingVerdict: "unknown",
        healthCheckDueAt: null,
      })
      expect(account?.revision).toBeGreaterThanOrEqual(first + 3)
    })
  })

  test("retention deletes old resolved items and dispatched events only, never an undispatched event", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seed(tx)
      await writeFailing(tx, workspaceId, minutes(0))
      await writeHealthy(tx, workspaceId, minutes(1))
      expect(await attention.deleteResolvedBefore(minutes(2), 1000, tx)).toBe(1)
      expect(await itemsOf(tx, workspaceId)).toEqual([])
      expect(
        await attention.deleteDispatchedEventsBefore(minutes(10_000), 1000, tx),
      ).toBe(0)
      expect(await eventsOf(tx, workspaceId)).toHaveLength(2)
    })
  })
})
