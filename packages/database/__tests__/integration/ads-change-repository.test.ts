// @vitest-environment node

/**
 * The write history against a real PostgreSQL (needs the `ads_change`
 * migration): the durable claim, the replay of a key, rows that only move
 * forward, the answer built from the rows, what recovery may take, keyset
 * paging and retention. Every case runs in a transaction that is rolled back.
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { describe, expect, test } from "vitest"
import { db, eq, sql } from "../../src/client"
import { SEND_ATTEMPTED_CODE } from "../../src/partials/ads-change"
import {
  type AdsChangeRowInput,
  adsChangeRepository,
} from "../../src/repositories/ads-change"
// biome-ignore lint/performance/noNamespaceImport: test seeds use the schema
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

type Tx = Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0]

const seedWorkspace = async (tx: Tx) => {
  const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`
  const { workspaceId, ownerId } = await seedOwnerWorkspace(tx, {
    prefix: "ads-change",
    suffix,
  })
  return { workspaceId, ownerId }
}

const scopeOf = (workspaceId: string) => ({
  workspaceId,
  actorKind: "token" as const,
  actorId: "api-token:1",
  procedure: "ads.updateEntityStatus",
})

const claim = (
  tx: Tx,
  workspaceId: string,
  key: string | null,
  fingerprint = "fp",
) =>
  adsChangeRepository.claimRequest(
    {
      ...scopeOf(workspaceId),
      idempotencyKey: key,
      fingerprint,
      payload: { ids: ["1", "2"] },
    },
    tx,
  )

const row = (
  rowIndex: number,
  overrides: Partial<AdsChangeRowInput> = {},
): AdsChangeRowInput => ({
  rowIndex,
  network: "meta",
  adAccountKey: "act_1",
  level: "campaign",
  objectKey: String(rowIndex + 1),
  field: "status",
  expected: "ACTIVE",
  target: "paused",
  observed: null,
  state: "unknown",
  code: SEND_ATTEMPTED_CODE,
  ...overrides,
})

describe.skipIf(!realDatabaseUrl())("ads change repository", () => {
  test("a key claims once; the same key again returns the stored request, a call without a key is always new", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const first = await claim(tx, workspaceId, "key-1")
      const again = await claim(tx, workspaceId, "key-1")
      expect(first.kind).toBe("claimed")
      expect(again.kind).toBe("existing")
      if (first.kind === "claimed" && again.kind === "existing") {
        expect(again.request.id).toBe(first.request.id)
        expect(again.request.state).toBe("sending")
      }
      const noKeyA = await claim(tx, workspaceId, null)
      const noKeyB = await claim(tx, workspaceId, null)
      expect([noKeyA.kind, noKeyB.kind]).toEqual(["claimed", "claimed"])
    })
  })

  test("another caller or another workspace with the same key is a different claim", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const other = await seedWorkspace(tx)
      await claim(tx, workspaceId, "key-1")
      const otherCaller = await adsChangeRepository.claimRequest(
        {
          ...scopeOf(workspaceId),
          actorId: "api-token:2",
          idempotencyKey: "key-1",
          fingerprint: "fp",
          payload: {},
        },
        tx,
      )
      const otherWorkspace = await claim(tx, other.workspaceId, "key-1")
      expect(otherCaller.kind).toBe("claimed")
      expect(otherWorkspace.kind).toBe("claimed")
    })
  })

  test("a workspace being purged takes no new request", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      await tx
        .update(schema.workspaceModel)
        .set({ purgeStartedAt: new Date() })
        .where(eq(schema.workspaceModel.id, workspaceId))
      expect((await claim(tx, workspaceId, "key-1")).kind).toBe(
        "workspaceUnavailable",
      )
    })
  })

  test("rows only move forward: an intent is replaced by an answer, a definite answer is never replaced", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const claimed = await claim(tx, workspaceId, null)
      if (claimed.kind !== "claimed") {
        throw new Error("expected a claim")
      }
      const requestId = claimed.request.id
      const settle = (rows: AdsChangeRowInput[]) =>
        adsChangeRepository.settleChanges({ workspaceId, requestId, rows }, tx)
      const stateOf = async (index: number) =>
        (
          await adsChangeRepository.listChangesOfRequest(
            { workspaceId, requestId },
            tx,
          )
        ).find((change) => change.rowIndex === index)

      await settle([row(0), row(1)])
      expect((await stateOf(0))?.code).toBe(SEND_ATTEMPTED_CODE)

      await settle([row(0, { state: "unknown", code: "readBackFailed" })])
      expect((await stateOf(0))?.code).toBe("readBackFailed")

      await settle([
        row(0, { state: "applied", code: null, observed: "PAUSED" }),
      ])
      expect((await stateOf(0))?.state).toBe("applied")

      // The recovery job arrives late with an unknown: the applied row stays.
      await settle([row(0, { state: "unknown", code: "writeUnconfirmed" })])
      const kept = await stateOf(0)
      expect(kept?.state).toBe("applied")
      expect(kept?.observed).toBe("PAUSED")

      // A definite answer is not replaced by another definite answer either.
      await settle([row(0, { state: "rejected", code: "providerRejected" })])
      expect((await stateOf(0))?.state).toBe("applied")

      // An unknown row that is not an intent is replaced by a definite answer only.
      await settle([row(1, { state: "unknown", code: "writeUnconfirmed" })])
      await settle([row(1, { state: "unknown", code: "readBackFailed" })])
      expect((await stateOf(1))?.code).toBe("writeUnconfirmed")
      await settle([row(1, { state: "applied", code: null })])
      expect((await stateOf(1))?.state).toBe("applied")
    })
  })

  test("the answer is built from the rows under the request's lock and can be built again as rows improve", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const claimed = await claim(tx, workspaceId, "key-1")
      if (claimed.kind !== "claimed") {
        throw new Error("expected a claim")
      }
      const requestId = claimed.request.id
      await adsChangeRepository.settleChanges(
        { workspaceId, requestId, rows: [row(0)] },
        tx,
      )
      const build = (rows: { state: string }[]) => ({
        states: rows.map((change) => change.state),
      })
      const first = await adsChangeRepository.finishRequestFromRows(
        { workspaceId, id: requestId, build },
        tx,
      )
      expect(first).toEqual({ states: ["unknown"] })
      const stored = await adsChangeRepository.findRequestByKey(
        { ...scopeOf(workspaceId), idempotencyKey: "key-1" },
        tx,
      )
      expect(stored?.state).toBe("done")
      expect(stored?.finishedAt).not.toBeNull()

      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId,
          rows: [row(0, { state: "applied", code: null })],
        },
        tx,
      )
      const second = await adsChangeRepository.finishRequestFromRows(
        { workspaceId, id: requestId, build },
        tx,
      )
      expect(second).toEqual({ states: ["applied"] })
    })
  })

  test("the recovery job takes only requests unanswered for the stale window, counts the take, and puts one back", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const old = await claim(tx, workspaceId, null)
      const fresh = await claim(tx, workspaceId, null)
      const done = await claim(tx, workspaceId, null)
      if (
        old.kind !== "claimed" ||
        fresh.kind !== "claimed" ||
        done.kind !== "claimed"
      ) {
        throw new Error("expected claims")
      }
      await tx.execute(sql`
        UPDATE "AdsChangeRequest" SET "updatedAt" = now() - interval '30 minutes'
        WHERE "id" IN (${old.request.id}::bigint, ${done.request.id}::bigint)`)
      await adsChangeRepository.finishRequestFromRows(
        { workspaceId, id: done.request.id, build: () => ({}) },
        tx,
      )
      await tx.execute(sql`
        UPDATE "AdsChangeRequest" SET "updatedAt" = now() - interval '30 minutes'
        WHERE "id" = ${done.request.id}::bigint`)

      const taken = await adsChangeRepository.takeForRecovery(
        { staleBefore: new Date(Date.now() - 10 * 60_000), limit: 10 },
        tx,
      )
      expect(taken.map((request) => request.id)).toEqual([old.request.id])
      expect(taken[0]?.state).toBe("recovering")
      expect(taken[0]?.attempts).toBe(1)

      // Taken just now: not taken again until it is stale again.
      expect(
        await adsChangeRepository.takeForRecovery(
          { staleBefore: new Date(Date.now() - 10 * 60_000), limit: 10 },
          tx,
        ),
      ).toEqual([])
      await adsChangeRepository.releaseForRetry(
        { workspaceId, id: old.request.id },
        tx,
      )
      const [released] = await tx
        .select({
          state: schema.adsChangeRequestModel.state,
          attempts: schema.adsChangeRequestModel.attempts,
        })
        .from(schema.adsChangeRequestModel)
        .where(eq(schema.adsChangeRequestModel.id, old.request.id))
      expect(released).toEqual({ state: "sending", attempts: 1 })
    })
  })

  test("the history filters by stored field and by who made the change", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const claimed = await claim(tx, workspaceId, null)
      if (claimed.kind !== "claimed") {
        throw new Error("expected a claim")
      }
      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId: claimed.request.id,
          rows: [
            row(0, { state: "applied", code: null, field: "dailyBudget" }),
            row(1, { state: "applied", code: null, field: "lifetimeBudget" }),
            row(2, { state: "applied", code: null, field: "endTime" }),
          ],
        },
        tx,
      )
      const budgets = await adsChangeRepository.listChanges(
        { workspaceId, limit: 10, fields: ["dailyBudget", "lifetimeBudget"] },
        tx,
      )
      const byToken = await adsChangeRepository.listChanges(
        { workspaceId, limit: 10, actorKind: "token", actorId: "api-token:1" },
        tx,
      )
      const byOther = await adsChangeRepository.listChanges(
        { workspaceId, limit: 10, actorKind: "member", actorId: "999" },
        tx,
      )

      expect(budgets.map((change) => change.field).sort()).toEqual([
        "dailyBudget",
        "lifetimeBudget",
      ])
      expect(byToken).toHaveLength(3)
      expect(byOther).toHaveLength(0)
    })
  })

  test("a page of the history is newest first, filtered, and the cursor neither repeats nor skips rows", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const claimed = await claim(tx, workspaceId, null)
      if (claimed.kind !== "claimed") {
        throw new Error("expected a claim")
      }
      const requestId = claimed.request.id
      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId,
          rows: [0, 1, 2, 3, 4].map((index) =>
            row(index, {
              state: "applied",
              code: null,
              network: index === 4 ? "google" : "meta",
            }),
          ),
        },
        tx,
      )
      const first = await adsChangeRepository.listChanges(
        { workspaceId, limit: 2, network: "meta" },
        tx,
      )
      expect(first).toHaveLength(2)
      const last = first.at(-1)
      if (!last) {
        throw new Error("expected a row")
      }
      const second = await adsChangeRepository.listChanges(
        {
          workspaceId,
          limit: 5,
          network: "meta",
          after: { id: last.id },
        },
        tx,
      )
      const seen = [...first, ...second].map((change) => change.objectKey)
      expect(new Set(seen).size).toBe(4)
      expect(seen).toHaveLength(4)
      expect(first[0]?.actorId).toBe("api-token:1")
    })
  })

  test("retention deletes answered requests older than the cutoff with their rows, in batches, and leaves open ones", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const oldDone = await claim(tx, workspaceId, null)
      const recent = await claim(tx, workspaceId, null)
      const open = await claim(tx, workspaceId, null)
      if (
        oldDone.kind !== "claimed" ||
        recent.kind !== "claimed" ||
        open.kind !== "claimed"
      ) {
        throw new Error("expected claims")
      }
      await adsChangeRepository.settleChanges(
        { workspaceId, requestId: oldDone.request.id, rows: [row(0)] },
        tx,
      )
      for (const request of [oldDone.request, recent.request]) {
        await adsChangeRepository.finishRequestFromRows(
          { workspaceId, id: request.id, build: () => ({}) },
          tx,
        )
      }
      await tx.execute(sql`
        UPDATE "AdsChangeRequest" SET "finishedAt" = now() - interval '30 months'
        WHERE "id" = ${oldDone.request.id}::bigint`)
      const deleted = await adsChangeRepository.deleteExpired(
        { now: new Date(), months: 25, limit: 10 },
        tx,
      )
      expect(deleted).toBe(1)
      expect(
        await adsChangeRepository.listChangesOfRequest(
          { workspaceId, requestId: oldDone.request.id },
          tx,
        ),
      ).toEqual([])
      const remaining = await tx
        .select({ id: schema.adsChangeRequestModel.id })
        .from(schema.adsChangeRequestModel)
        .where(eq(schema.adsChangeRequestModel.workspaceId, workspaceId))
      expect(remaining.map((request) => request.id).sort()).toEqual(
        [recent.request.id, open.request.id].sort(),
      )
    })
  })
  test("an intent is stored only while the request is still sending; once recovery took it, nothing is stored and the caller must not send", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const claimed = await claim(tx, workspaceId, null)
      if (claimed.kind !== "claimed") {
        throw new Error("expected a claim")
      }
      const requestId = claimed.request.id
      const intent = (rows: AdsChangeRowInput[]) =>
        adsChangeRepository.settleChanges(
          { workspaceId, requestId, rows, requireOpenRequest: true },
          tx,
        )
      expect(await intent([row(0)])).toBe(true)

      await tx.execute(sql`
        UPDATE "AdsChangeRequest" SET "updatedAt" = now() - interval '30 minutes'
        WHERE "id" = ${requestId}::bigint`)
      await adsChangeRepository.takeForRecovery(
        { staleBefore: new Date(Date.now() - 10 * 60_000), limit: 10 },
        tx,
      )
      expect(await intent([row(1)])).toBe(false)
      const stored = await adsChangeRepository.listChangesOfRequest(
        { workspaceId, requestId },
        tx,
      )
      expect(stored.map((change) => change.rowIndex)).toEqual([0])

      // The outcome of an intent stored earlier is still accepted after the take.
      expect(
        await adsChangeRepository.settleChanges(
          {
            workspaceId,
            requestId,
            rows: [row(0, { state: "applied", code: null })],
          },
          tx,
        ),
      ).toBe(true)
    })
  })

  test("a workspace being purged stores no intent: false comes back", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const claimed = await claim(tx, workspaceId, null)
      if (claimed.kind !== "claimed") {
        throw new Error("expected a claim")
      }
      await tx
        .update(schema.workspaceModel)
        .set({ purgeStartedAt: new Date() })
        .where(eq(schema.workspaceModel.id, workspaceId))
      expect(
        await adsChangeRepository.settleChanges(
          {
            workspaceId,
            requestId: claimed.request.id,
            rows: [row(0)],
            requireOpenRequest: true,
          },
          tx,
        ),
      ).toBe(false)
      expect(
        await adsChangeRepository.listChangesOfRequest(
          { workspaceId, requestId: claimed.request.id },
          tx,
        ),
      ).toEqual([])
    })
  })

  test("a refusal that knows no before-value keeps the one the intent recorded", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const claimed = await claim(tx, workspaceId, null)
      if (claimed.kind !== "claimed") {
        throw new Error("expected a claim")
      }
      const requestId = claimed.request.id
      await adsChangeRepository.settleChanges(
        { workspaceId, requestId, rows: [row(0)] },
        tx,
      )
      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId,
          rows: [
            row(0, {
              state: "rejected",
              code: "providerRejected",
              expected: null,
              adAccountKey: null,
            }),
          ],
        },
        tx,
      )
      const [stored] = await adsChangeRepository.listChangesOfRequest(
        { workspaceId, requestId },
        tx,
      )
      expect(stored).toMatchObject({
        state: "rejected",
        expected: "ACTIVE",
        adAccountKey: "act_1",
      })
    })
  })

  test("a request whose caller still holds an unresolved intent is not closed when asked not to", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const claimed = await claim(tx, workspaceId, null)
      if (claimed.kind !== "claimed") {
        throw new Error("expected a claim")
      }
      const requestId = claimed.request.id
      await adsChangeRepository.settleChanges(
        { workspaceId, requestId, rows: [row(0)] },
        tx,
      )
      const refused = await adsChangeRepository.finishRequestFromRows(
        {
          workspaceId,
          id: requestId,
          canClose: () => false,
          build: () => ({}),
        },
        tx,
      )
      expect(refused).toBeNull()
      const [request] = await tx
        .select({ state: schema.adsChangeRequestModel.state })
        .from(schema.adsChangeRequestModel)
        .where(eq(schema.adsChangeRequestModel.id, requestId))
      expect(request?.state).toBe("sending")
    })
  })
  test("retention counts calendar months from the end of a month: nothing inside the 25 months goes early", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const inside = await claim(tx, workspaceId, null)
      const outside = await claim(tx, workspaceId, null)
      if (inside.kind !== "claimed" || outside.kind !== "claimed") {
        throw new Error("expected claims")
      }
      for (const request of [inside.request, outside.request]) {
        await adsChangeRepository.finishRequestFromRows(
          { workspaceId, id: request.id, build: () => ({}) },
          tx,
        )
      }
      // On 31 March 2027 the cutoff is the end of February 2025.
      await tx.execute(sql`
        UPDATE "AdsChangeRequest" SET "finishedAt" = '2025-03-02T00:00:00Z'
        WHERE "id" = ${inside.request.id}::bigint`)
      await tx.execute(sql`
        UPDATE "AdsChangeRequest" SET "finishedAt" = '2025-02-27T00:00:00Z'
        WHERE "id" = ${outside.request.id}::bigint`)
      const deleted = await adsChangeRepository.deleteExpired(
        { now: new Date("2027-03-31T12:00:00Z"), months: 25, limit: 10 },
        tx,
      )
      expect(deleted).toBe(1)
      const remaining = await tx
        .select({ id: schema.adsChangeRequestModel.id })
        .from(schema.adsChangeRequestModel)
        .where(eq(schema.adsChangeRequestModel.workspaceId, workspaceId))
      expect(remaining.map((request) => request.id)).toEqual([
        inside.request.id,
      ])
    })
  })

  test("a row that improves after its request was answered reopens the request for the recovery job; a repeat that changes nothing does not", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const claimed = await claim(tx, workspaceId, "key-1")
      if (claimed.kind !== "claimed") {
        throw new Error("expected a claim")
      }
      const requestId = claimed.request.id
      const stateOfRequest = async () =>
        (
          await adsChangeRepository.findRequestByKey(
            { ...scopeOf(workspaceId), idempotencyKey: "key-1" },
            tx,
          )
        )?.state
      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId,
          rows: [row(0, { state: "unknown", code: "writeUnconfirmed" })],
        },
        tx,
      )
      await adsChangeRepository.finishRequestFromRows(
        { workspaceId, id: requestId, build: () => ({ answered: true }) },
        tx,
      )
      expect(await stateOfRequest()).toBe("done")

      // Nothing improves: the answer stands.
      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId,
          rows: [row(0, { state: "unknown", code: "readBackFailed" })],
        },
        tx,
      )
      expect(await stateOfRequest()).toBe("done")

      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId,
          rows: [row(0, { state: "applied", code: null })],
        },
        tx,
      )
      expect(await stateOfRequest()).toBe("sending")
      const taken = await adsChangeRepository.takeForRecovery(
        { staleBefore: new Date(Date.now() - 10 * 60_000), limit: 10 },
        tx,
      )
      expect(taken.map((request) => request.id)).toContain(requestId)
    })
  })

  test("the wait a first answer carried is stored with the row", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const claimed = await claim(tx, workspaceId, null)
      if (claimed.kind !== "claimed") {
        throw new Error("expected a claim")
      }
      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId: claimed.request.id,
          rows: [
            row(0, { state: "applied", code: null, retryAfterSeconds: 30 }),
          ],
        },
        tx,
      )
      const [stored] = await adsChangeRepository.listChangesOfRequest(
        { workspaceId, requestId: claimed.request.id },
        tx,
      )
      expect(stored?.retryAfterSeconds).toBe(30)
    })
  })

  test("the value an object held 24 hours ago is the expected value of its first change that was sent or may have been, never a refusal or a no-op", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const since = new Date(Date.now() - 60_000)
      const first = await claim(tx, workspaceId, null)
      if (first.kind !== "claimed") {
        throw new Error("not claimed")
      }
      const budgetRow = (
        rowIndex: number,
        overrides: Partial<AdsChangeRowInput>,
      ) =>
        row(rowIndex, {
          level: "adSet",
          objectKey: "200",
          field: "dailyBudget",
          ...overrides,
        })
      const where = {
        workspaceId,
        network: "meta",
        objectKey: "200",
        field: "dailyBudget",
        since,
      }

      expect(await adsChangeRepository.findFirstSentSince(where, tx)).toBeNull()

      // A refusal and a no-op change nothing: they do not move the baseline.
      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId: first.request.id,
          rows: [
            budgetRow(0, {
              expected: "50.00",
              state: "rejected",
              code: "stale",
            }),
            budgetRow(1, {
              expected: "50.00",
              state: "applied",
              code: "alreadyAtTarget",
            }),
          ],
        },
        tx,
      )
      expect(await adsChangeRepository.findFirstSentSince(where, tx)).toBeNull()

      // The first change that may have been sent gives the value at the start of the window.
      const second = await claim(tx, workspaceId, null)
      const third = await claim(tx, workspaceId, null)
      if (second.kind !== "claimed" || third.kind !== "claimed") {
        throw new Error("not claimed")
      }
      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId: second.request.id,
          rows: [
            budgetRow(0, { expected: "100.00", state: "applied", code: null }),
          ],
        },
        tx,
      )
      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId: third.request.id,
          rows: [
            budgetRow(0, { expected: "150.00", state: "applied", code: null }),
          ],
        },
        tx,
      )
      expect(await adsChangeRepository.findFirstSentSince(where, tx)).toEqual({
        expected: "100.00",
      })
      // Another field, another object, a later window: none.
      expect(
        await adsChangeRepository.findFirstSentSince(
          { ...where, field: "lifetimeBudget" },
          tx,
        ),
      ).toBeNull()
      expect(
        await adsChangeRepository.findFirstSentSince(
          { ...where, since: new Date(Date.now() + 60_000) },
          tx,
        ),
      ).toBeNull()
    })
  })

  test("changes the network accepted are taken once per look, settle only for the look that took them, and never move twice", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedWorkspace(tx)
      const claimed = await claim(tx, workspaceId, null)
      if (claimed.kind !== "claimed") {
        throw new Error("expected a claim")
      }
      const requestId = claimed.request.id
      const past = new Date(Date.now() - 60_000)
      const future = new Date(Date.now() + 3_600_000)
      const accepted = (rowIndex: number, effectiveAt: Date | null) =>
        row(rowIndex, {
          network: "tiktok",
          field: rowIndex === 2 ? "duplicate" : "dailyBudget",
          state: "accepted",
          code: null,
          effectiveAt,
          vendorTaskId: rowIndex === 2 ? "task-1" : null,
        })
      await adsChangeRepository.settleChanges(
        {
          workspaceId,
          requestId,
          rows: [accepted(0, past), accepted(1, future), accepted(2, null)],
        },
        tx,
      )
      const open = await adsChangeRepository.findPendingScheduled(
        {
          workspaceId,
          network: "tiktok",
          objectKey: "1",
          field: "dailyBudget",
        },
        tx,
      )
      expect(open?.state).toBe("accepted")

      // Due now: the one whose time has come and the task with no time; not the future one.
      const first = await adsChangeRepository.takeAcceptedDue(
        { now: new Date(Date.now() + 10_000), minPollMs: 0, limit: 10 },
        tx,
      )
      expect(first.map((change) => change.rowIndex).sort()).toEqual([0, 2])
      // A look right after is too soon for the poll interval.
      expect(
        await adsChangeRepository.takeAcceptedDue(
          { now: new Date(Date.now() + 10_000), minPollMs: 60_000, limit: 10 },
          tx,
        ),
      ).toEqual([])

      // A later look took the same change again: the first look's answer is stale.
      const stale = first.find((change) => change.rowIndex === 0)
      const later = await adsChangeRepository.takeAcceptedDue(
        { now: new Date(Date.now() + 20_000), minPollMs: 0, limit: 10 },
        tx,
      )
      const current = later.find((change) => change.rowIndex === 0)
      if (!(stale && current)) {
        throw new Error("expected both looks to have taken the change")
      }
      const settle = (claimedAt: Date, state: "applied" | "unknown") =>
        adsChangeRepository.settleAcceptedChange(
          {
            workspaceId,
            id: stale.id,
            state,
            code: state === "applied" ? "reconciled" : "writeUnconfirmed",
            observed: "150.00",
            claimedAt,
          },
          tx,
        )
      expect(await settle(stale.updatedAt, "unknown")).toBe(false)
      expect(await settle(current.updatedAt, "applied")).toBe(true)
      // A final row never moves again, and it is no longer open.
      expect(await settle(current.updatedAt, "unknown")).toBe(false)
      const rows = await adsChangeRepository.listChangesOfRequest(
        { workspaceId, requestId },
        tx,
      )
      expect(rows.find((change) => change.rowIndex === 0)).toMatchObject({
        state: "applied",
        observed: "150.00",
      })
      expect(
        await adsChangeRepository.findPendingScheduled(
          {
            workspaceId,
            network: "tiktok",
            objectKey: "1",
            field: "dailyBudget",
          },
          tx,
        ),
      ).toBeNull()
    })
  })
})
