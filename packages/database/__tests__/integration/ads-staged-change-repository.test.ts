// @vitest-environment node

/**
 * The staged-change table against a real PostgreSQL (needs the
 * `ads_staged_changes` migration): the one-statement transitions that make two
 * approvers at once a single winner, the expiry rule, the open-twin unique
 * index, the attempt fence of a close, and the bounded expiry and retention
 * batches. Every case runs in a transaction that is rolled back. Skipped unless
 * `DATABASE_URL` points at a reachable database.
 */

import { describe, expect, test } from "vitest"
import { db } from "../../src/client"
import { adsStagedChangeRepository } from "../../src/repositories/ads-staged-change"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

const DAY_MS = 24 * 60 * 60 * 1000
const PROPOSER = { kind: "token", id: "api-token:1", personId: null } as const
const APPROVER = { kind: "token", id: "api-token:2" } as const
const OTHER = { kind: "token", id: "api-token:3" } as const

const stageInput = (
  workspaceId: string,
  fingerprint: string,
  expiresAt = new Date(Date.now() + 7 * DAY_MS),
) => ({
  workspaceId,
  procedure: "ads.updateEntity",
  category: "money" as const,
  network: "meta",
  level: "adSet",
  payload: { id: "200" },
  previewBound: null,
  fingerprint,
  proposer: PROPOSER,
  expiresAt,
})

describe.skipIf(!realDatabaseUrl())("ads staged change repository", () => {
  test("the same open payload is one row; once it is decided a new one can be staged", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-staged",
        suffix: String(Date.now()),
      })

      const first = await adsStagedChangeRepository.stage(
        stageInput(workspaceId, "fp-1"),
        tx,
      )
      const twin = await adsStagedChangeRepository.stage(
        stageInput(workspaceId, "fp-1"),
        tx,
      )
      if (first.kind !== "staged") {
        throw new Error("not staged")
      }
      await adsStagedChangeRepository.takeForDecision(
        {
          workspaceId,
          id: first.row.id,
          decision: "rejected",
          decider: APPROVER,
          now: new Date(),
        },
        tx,
      )
      const again = await adsStagedChangeRepository.stage(
        stageInput(workspaceId, "fp-1"),
        tx,
      )

      expect(twin).toMatchObject({ kind: "staged", isNew: false })
      expect(twin.kind === "staged" && twin.row.id).toBe(first.row.id)
      expect(again).toMatchObject({ kind: "staged", isNew: true })
      expect(again.kind === "staged" && again.row.id).not.toBe(first.row.id)
    })
  })

  test("of two deciders only the first takes the row; an expired row is never taken, and a reject and an approve cannot both win", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-staged",
        suffix: String(Date.now()),
      })
      const staged = await adsStagedChangeRepository.stage(
        stageInput(workspaceId, "fp-2"),
        tx,
      )
      const overdue = await adsStagedChangeRepository.stage(
        stageInput(workspaceId, "fp-3", new Date(Date.now() - 1000)),
        tx,
      )
      if (staged.kind !== "staged" || overdue.kind !== "staged") {
        throw new Error("not staged")
      }
      const take = (
        id: string,
        decision: "approving" | "rejected",
        decider: typeof APPROVER,
      ) =>
        adsStagedChangeRepository.takeForDecision(
          { workspaceId, id, decision, decider, now: new Date() },
          tx,
        )

      const winner = await take(staged.row.id, "approving", APPROVER)
      const loser = await take(staged.row.id, "approving", OTHER)
      const reject = await take(staged.row.id, "rejected", OTHER)
      const late = await take(overdue.row.id, "approving", APPROVER)

      expect(winner).toMatchObject({
        state: "approving",
        deciderId: "api-token:2",
      })
      expect(loser).toBeNull()
      expect(reject).toBeNull()
      expect(late).toBeNull()
    })
  })

  test("a close needs the same decider and the same attempt; a release adds an attempt and frees the row for the next approver", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-staged",
        suffix: String(Date.now()),
      })
      const staged = await adsStagedChangeRepository.stage(
        stageInput(workspaceId, "fp-4"),
        tx,
      )
      if (staged.kind !== "staged") {
        throw new Error("not staged")
      }
      const { id } = staged.row
      await adsStagedChangeRepository.takeForDecision(
        {
          workspaceId,
          id,
          decision: "approving",
          decider: APPROVER,
          now: new Date(),
        },
        tx,
      )

      const otherDecider = await adsStagedChangeRepository.finish(
        {
          workspaceId,
          id,
          decider: OTHER,
          attempts: 0,
          state: "applied",
          resultRequestId: null,
          resultCode: null,
          result: null,
        },
        tx,
      )
      const released = await adsStagedChangeRepository.release(
        {
          workspaceId,
          id,
          decider: APPROVER,
          attempts: 0,
          resultCode: "throttled",
        },
        tx,
      )
      const staleClose = await adsStagedChangeRepository.finish(
        {
          workspaceId,
          id,
          decider: APPROVER,
          attempts: 0,
          state: "applied",
          resultRequestId: null,
          resultCode: null,
          result: null,
        },
        tx,
      )
      const next = await adsStagedChangeRepository.takeForDecision(
        {
          workspaceId,
          id,
          decision: "approving",
          decider: OTHER,
          now: new Date(),
        },
        tx,
      )
      const closed = await adsStagedChangeRepository.finish(
        {
          workspaceId,
          id,
          decider: OTHER,
          attempts: 1,
          state: "applied",
          resultRequestId: "9",
          resultCode: null,
          result: { ok: true },
        },
        tx,
      )

      expect(otherDecider).toBeNull()
      expect(released).toMatchObject({
        state: "pending",
        attempts: 1,
        deciderId: null,
        resultCode: "throttled",
      })
      expect(staleClose).toBeNull()
      expect(next).toMatchObject({ state: "approving", attempts: 1 })
      expect(closed).toMatchObject({
        state: "applied",
        resultRequestId: "9",
        result: { ok: true },
      })
    })
  })

  test("expiry marks only overdue pending rows, in batches; closed rows past the retention are deleted, open ones never", async () => {
    await withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-staged",
        suffix: String(Date.now()),
      })
      const past = new Date(Date.now() - 1000)
      for (const fingerprint of ["fp-a", "fp-b", "fp-c"]) {
        await adsStagedChangeRepository.stage(
          stageInput(workspaceId, fingerprint, past),
          tx,
        )
      }
      await adsStagedChangeRepository.stage(stageInput(workspaceId, "fp-d"), tx)

      const first = await adsStagedChangeRepository.expireDue(
        { now: new Date(), limit: 2 },
        tx,
      )
      const second = await adsStagedChangeRepository.expireDue(
        { now: new Date(), limit: 2 },
        tx,
      )
      const farFuture = new Date(Date.now() + 1000 * DAY_MS)
      const deleted = await adsStagedChangeRepository.deleteClosedBefore(
        { before: farFuture, limit: 100 },
        tx,
      )
      const left = await adsStagedChangeRepository.list(
        { workspaceId, limit: 10 },
        tx,
      )

      expect(first).toBeGreaterThanOrEqual(2)
      expect(second).toBeGreaterThanOrEqual(1)
      expect(deleted).toBeGreaterThanOrEqual(3)
      expect(left.map((row) => row.state)).toEqual(["pending"])
    })
  })
})
