// @vitest-environment node

/**
 * The runs of the ad inventory sync against a real PostgreSQL: one queued pass
 * per token (duplicate jobs, takeover), fenced settlement (lost access paths and
 * jobs change only with the claim), "sync now" and cancel, a postponed run that
 * is not a failure, a cut listing that is not a success, the workspace-level
 * discovery claim, the retention loop and the writers that race the cleanup.
 * Rolled-back transactions, except where two connections are the point.
 * Skipped unless `DATABASE_URL` points at a database with the `Advertising*` tables.
 */

import { eq } from "drizzle-orm"
import { describe, expect, test } from "vitest"
import { type DatabaseClient, db } from "../../src/client"
import {
  advertisingDiscoveryRepository,
  advertisingInventoryRepository,
  advertisingSyncRepository,
} from "../../src/repositories/advertising-inventory"
// biome-ignore lint/performance/noNamespaceImport: the seeds insert into several tables
import * as schema from "../../src/schema"
import {
  seedOwnerWorkspace,
  withRolledBackTransaction,
} from "./conversion-seed"
import { realDatabaseUrl } from "./database-url"

type Tx = Parameters<Parameters<typeof withRolledBackTransaction>[1]>[0]

const T0 = new Date("2026-12-01T10:00:00Z")

/** What the deletion slices are given: the account was tombstoned at T0, the retention cutoff is just after it. */
const deletionCutoff = {
  now: T0,
  tombstonedBefore: new Date(T0.getTime() + 1),
  isAttentionEnabled: true,
}

/** The network proved the account gone at T0 (the state the deletion job selects). */
const markAccountDeleted = (tx: DatabaseClient, accountId: string) =>
  tx
    .update(schema.advertisingAccountModel)
    .set({ lifecycle: "deleted", tombstonedAt: T0 })
    .where(eq(schema.advertisingAccountModel.id, accountId))
const MINUTE_MS = 60_000
const at = (minutes: number) => new Date(T0.getTime() + minutes * MINUTE_MS)
const queuedUntil = (now: Date) => new Date(now.getTime() + 10 * MINUTE_MS)
const stalledBefore = (now: Date) => new Date(now.getTime() - 15 * MINUTE_MS)

const queue = (tx: Tx, now: Date, accountId: string) =>
  advertisingSyncRepository
    .queueDue(
      {
        batchSize: 500,
        now,
        queuedUntil: queuedUntil(now),
        stalledBefore: stalledBefore(now),
      },
      tx,
    )
    .then((rows) =>
      rows.filter((row) => row.advertisingAccountId === accountId),
    )

const findSyncState = async (tx: Tx, accountId: string) => {
  const [row] = await tx
    .select()
    .from(schema.advertisingSyncStateModel)
    .where(eq(schema.advertisingSyncStateModel.advertisingAccountId, accountId))
  return row
}

const findSyncJob = async (tx: Tx, id: string) => {
  const [row] = await tx
    .select()
    .from(schema.advertisingSyncJobModel)
    .where(eq(schema.advertisingSyncJobModel.id, id))
  return row
}

describe.skipIf(!realDatabaseUrl())("advertising inventory runs", () => {
  const run = (
    fn: (input: {
      tx: Tx
      workspaceId: string
      accountId: string
    }) => Promise<void>,
  ) =>
    withRolledBackTransaction(db, async (tx) => {
      const { workspaceId } = await seedOwnerWorkspace(tx, {
        prefix: "ads-runs",
        suffix: String(Date.now()),
      })
      const [stored] = await advertisingInventoryRepository.upsertSeenAccounts(
        {
          credentialId: "cred-1",
          workspaceId,
          network: "meta",
          generation: 1,
          now: T0,
          accounts: [
            {
              accountKey: "act_1",
              name: "Shop",
              currency: "USD",
              timezone: "UTC",
              status: "active",
              providerStatus: "1",
              lifecycle: "active",
            },
          ],
        },
        tx,
      )
      const accountId = stored?.id as string
      await advertisingInventoryRepository.ensureSyncStates(
        {
          workspaceId,
          states: [
            {
              advertisingAccountId: accountId,
              cadenceMinutes: 60,
              nextSyncAt: T0,
            },
          ],
        },
        tx,
      )
      await advertisingInventoryRepository.syncAccessPaths(
        {
          workspaceId,
          generation: 1,
          now: T0,
          accessByAccountId: new Map([
            [
              accountId,
              [
                {
                  accountKey: "act_1",
                  authorizationKind: "facebookAdsWorkspace",
                  authorizationId: "src-1",
                  loginCustomerId: null,
                },
              ],
            ],
          ]),
        },
        tx,
      )
      await fn({ tx, workspaceId, accountId })
    })

  const request = (tx: Tx, workspaceId: string, accountId: string, now: Date) =>
    advertisingSyncRepository.requestPass(
      {
        workspaceId,
        advertisingAccountId: accountId,
        requestedBy: "t1",
        now,
        cooldownMs: 5 * MINUTE_MS,
        queueExpiresAt: queuedUntil(now),
      },
      tx,
    )

  test("the scanner queues a due row once: a second scan of the same moment finds nothing (no duplicate pass per window)", () =>
    run(async ({ tx, accountId }) => {
      const first = await queue(tx, at(1), accountId)
      const second = await queue(tx, at(2), accountId)
      expect(first).toHaveLength(1)
      expect(second).toHaveLength(0)
    }))

  test("a queued pass whose job vanished is queued again with the SAME token after its expiry; a live one is left alone", () =>
    run(async ({ tx, accountId }) => {
      const [first] = await queue(tx, at(1), accountId)
      expect(await queue(tx, at(5), accountId)).toHaveLength(0)
      const [again] = await queue(tx, at(20), accountId)
      expect(again?.queueToken).toBe(first?.queueToken)
    }))

  test("takeover: a stalled run is queued under a NEW token, the old worker's write, settlement, access change and job changes are all refused", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const [firstQueued] = await queue(tx, at(1), accountId)
      const oldPass = {
        workspaceId,
        advertisingAccountId: accountId,
        claimToken: "old-worker",
        now: at(1),
      }
      const oldClaim = await advertisingSyncRepository.claimRun(
        {
          advertisingAccountId: accountId,
          queueToken: firstQueued?.queueToken as string,
          claimToken: "old-worker",
          now: at(1),
        },
        tx,
      )
      // A manual job is waiting while the old worker runs.
      await tx.insert(schema.advertisingSyncJobModel).values({
        workspaceId,
        advertisingAccountId: accountId,
        kind: "inventory",
        status: "running",
        queueToken: "irrelevant",
      })
      // No heartbeat for 30 minutes: the scanner takes the row over.
      const [taken] = await queue(tx, at(31), accountId)
      expect(taken?.queueToken).not.toBe(firstQueued?.queueToken)
      const newClaim = await advertisingSyncRepository.claimRun(
        {
          advertisingAccountId: accountId,
          queueToken: taken?.queueToken as string,
          claimToken: "new-worker",
          now: at(31),
        },
        tx,
      )
      expect(newClaim?.generation).toBe((oldClaim?.generation ?? 0) + 1)

      const isStaleSettleApplied = await advertisingSyncRepository.settleRun(
        {
          ...oldPass,
          generation: oldClaim?.generation ?? 0,
          outcome: {
            kind: "failure",
            category: "reconnectRequired",
            nextSyncAt: at(60),
          },
          lostAccessCategory: "reconnectRequired",
          jobSettlement: {
            status: "failed",
            errorCategory: "reconnectRequired",
          },
        },
        tx,
      )
      expect(isStaleSettleApplied).toBe(false)
      // The successor's run, the access path and the waiting job are untouched.
      const state = await findSyncState(tx, accountId)
      expect(state?.status).toBe("running")
      expect(state?.claimToken).toBe("new-worker")
      const [path] = await tx
        .select()
        .from(schema.advertisingAccountAccessModel)
      expect(path?.status).toBe("active")
      const [job] = await tx
        .select()
        .from(schema.advertisingSyncJobModel)
        .where(
          eq(schema.advertisingSyncJobModel.advertisingAccountId, accountId),
        )
      expect(job?.status).toBe("running")
      expect(
        await advertisingSyncRepository.heartbeat(
          { ...oldPass, generation: oldClaim?.generation ?? 0 },
          tx,
        ),
      ).toBe(false)
      expect(
        (
          await advertisingSyncRepository.applyInventoryPass(
            {
              ...oldPass,
              generation: oldClaim?.generation ?? 0,
              observedAt: oldPass.now,
              unreadFields: { campaign: [], adSet: [] },
              isComplete: true,
              campaigns: [],
              adSets: [],
              ads: [],
            },
            tx,
          )
        ).applied,
      ).toBe(false)
    }))

  test("settling a run applies, in the same step, the lost access paths and the jobs waiting for it", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const [queued] = await queue(tx, at(1), accountId)
      const claim = await advertisingSyncRepository.claimRun(
        {
          advertisingAccountId: accountId,
          queueToken: queued?.queueToken as string,
          claimToken: "w",
          now: at(1),
        },
        tx,
      )
      const requestResult = await request(tx, workspaceId, accountId, at(2))
      expect(requestResult.kind).toBe("running")
      await tx.insert(schema.advertisingSyncJobModel).values({
        workspaceId,
        advertisingAccountId: accountId,
        kind: "inventory",
        status: "running",
      })
      const settled = await advertisingSyncRepository.settleRun(
        {
          workspaceId,
          advertisingAccountId: accountId,
          claimToken: "w",
          generation: claim?.generation ?? 0,
          now: at(3),
          outcome: {
            kind: "failure",
            category: "reconnectRequired",
            nextSyncAt: at(400),
          },
          lostAccessCategory: "reconnectRequired",
          jobSettlement: {
            status: "failed",
            errorCategory: "reconnectRequired",
          },
        },
        tx,
      )
      expect(settled).toBe(true)
      const [path] = await tx
        .select()
        .from(schema.advertisingAccountAccessModel)
      expect(path).toMatchObject({
        status: "lost",
        lastErrorCategory: "reconnectRequired",
      })
      const [job] = await tx
        .select()
        .from(schema.advertisingSyncJobModel)
        .where(
          eq(schema.advertisingSyncJobModel.advertisingAccountId, accountId),
        )
      expect(job).toMatchObject({
        status: "failed",
        errorCategory: "reconnectRequired",
      })
    }))

  test("a closed gate postpones the run and puts its jobs back in the queue: nothing failed, no freshness lost", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const queuedJob = await request(tx, workspaceId, accountId, at(1))
      expect(queuedJob.kind).toBe("queued")
      const token = (queuedJob as { queueToken: string }).queueToken
      const claim = await advertisingSyncRepository.claimRun(
        {
          advertisingAccountId: accountId,
          queueToken: token,
          claimToken: "w",
          now: at(2),
        },
        tx,
      )
      await advertisingSyncRepository.startJobs(
        {
          workspaceId,
          advertisingAccountId: accountId,
          claimToken: "w",
          generation: claim?.generation ?? 0,
          now: at(2),
        },
        tx,
      )
      const settled = await advertisingSyncRepository.settleRun(
        {
          workspaceId,
          advertisingAccountId: accountId,
          claimToken: "w",
          generation: claim?.generation ?? 0,
          now: at(3),
          outcome: { kind: "later", nextSyncAt: at(15) },
          lostAccessCategory: null,
          jobSettlement: { status: "requeued" },
        },
        tx,
      )
      expect(settled).toBe(true)
      const state = await findSyncState(tx, accountId)
      expect(state).toMatchObject({
        status: "idle",
        lastErrorCategory: "throttled",
        lastSuccessAt: null,
      })
      const job = await findSyncJob(tx, (queuedJob as { jobId: string }).jobId)
      expect(job?.status).toBe("queued")
      expect(job?.errorCategory).toBeNull()
    }))

  test("a cut listing settles as partial: data kept, objects counted, but no freshness (lastSuccessAt) and a tooLarge mark", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const [queued] = await queue(tx, at(1), accountId)
      const claim = await advertisingSyncRepository.claimRun(
        {
          advertisingAccountId: accountId,
          queueToken: queued?.queueToken as string,
          claimToken: "w",
          now: at(1),
        },
        tx,
      )
      await advertisingSyncRepository.settleRun(
        {
          workspaceId,
          advertisingAccountId: accountId,
          claimToken: "w",
          generation: claim?.generation ?? 0,
          now: at(2),
          outcome: {
            kind: "partial",
            objectCount: 10_000,
            nextSyncAt: at(62),
            cadenceMinutes: 60,
          },
          lostAccessCategory: null,
          jobSettlement: null,
        },
        tx,
      )
      expect(await findSyncState(tx, accountId)).toMatchObject({
        lastSuccessAt: null,
        lastErrorCategory: "tooLarge",
        lastObjectCount: 10_000,
      })
    }))

  test("sync now: queues a pass, a second press joins it (one token, two jobs), a running pass and the cooldown are answered apart", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const first = await request(tx, workspaceId, accountId, at(1))
      const second = await request(tx, workspaceId, accountId, at(1))
      expect(first.kind).toBe("queued")
      expect(second.kind).toBe("joined")
      expect((second as { queueToken: string }).queueToken).toBe(
        (first as { queueToken: string }).queueToken,
      )

      const claim = await advertisingSyncRepository.claimRun(
        {
          advertisingAccountId: accountId,
          queueToken: (first as { queueToken: string }).queueToken,
          claimToken: "w",
          now: at(2),
        },
        tx,
      )
      expect((await request(tx, workspaceId, accountId, at(3))).kind).toBe(
        "running",
      )
      await advertisingSyncRepository.settleRun(
        {
          workspaceId,
          advertisingAccountId: accountId,
          claimToken: "w",
          generation: claim?.generation ?? 0,
          now: at(4),
          outcome: {
            kind: "success",
            objectCount: 1,
            nextSyncAt: at(64),
            cadenceMinutes: 60,
          },
          lostAccessCategory: null,
          jobSettlement: { status: "succeeded", objectCount: 1 },
        },
        tx,
      )
      // Idle again, asked 3 minutes ago: the cooldown answers with the real wait.
      expect(await request(tx, workspaceId, accountId, at(4))).toEqual({
        kind: "cooldown",
        retryAfterSeconds: 2 * 60,
      })
      expect((await request(tx, workspaceId, accountId, at(10))).kind).toBe(
        "queued",
      )
    }))

  test("an account that waits for budget or has no sync state cannot be asked for", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      await tx
        .update(schema.advertisingSyncStateModel)
        .set({ cadenceMinutes: null })
        .where(
          eq(schema.advertisingSyncStateModel.advertisingAccountId, accountId),
        )
      expect((await request(tx, workspaceId, accountId, at(1))).kind).toBe(
        "notSyncable",
      )
    }))

  test("cancel: the only job of a queued pass takes the pass back (token returned, row idle again, schedule untouched); a pass another job waits for stays", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const scheduled = (await findSyncState(tx, accountId))?.nextSyncAt
      const onlyRequest = await request(tx, workspaceId, accountId, at(1))
      const cancelled = await advertisingSyncRepository.cancelJob(
        {
          workspaceId,
          id: (onlyRequest as { jobId: string }).jobId,
          now: at(2),
        },
        tx,
      )
      expect(cancelled).toEqual({
        kind: "cancelled",
        removedToken: (onlyRequest as { queueToken: string }).queueToken,
      })
      const state = await findSyncState(tx, accountId)
      expect(state).toMatchObject({ status: "idle", queueToken: null })
      expect(state?.nextSyncAt).toEqual(scheduled)
      // The old token no longer claims.
      expect(
        await advertisingSyncRepository.claimRun(
          {
            advertisingAccountId: accountId,
            queueToken: (onlyRequest as { queueToken: string }).queueToken,
            claimToken: "w",
            now: at(3),
          },
          tx,
        ),
      ).toBeNull()

      const firstRequest = await request(tx, workspaceId, accountId, at(20))
      const secondRequest = await request(tx, workspaceId, accountId, at(20))
      const firstCancel = await advertisingSyncRepository.cancelJob(
        {
          workspaceId,
          id: (firstRequest as { jobId: string }).jobId,
          now: at(21),
        },
        tx,
      )
      expect(firstCancel).toEqual({ kind: "cancelled", removedToken: null })
      expect((await findSyncState(tx, accountId))?.status).toBe("queued")
      expect(secondRequest.kind).toBe("joined")
      expect(
        await advertisingSyncRepository.cancelJob(
          {
            workspaceId,
            id: (firstRequest as { jobId: string }).jobId,
            now: at(22),
          },
          tx,
        ),
      ).toEqual({
        kind: "finished",
      })
      expect(
        await advertisingSyncRepository.cancelJob(
          { workspaceId, id: "999", now: at(22) },
          tx,
        ),
      ).toEqual({
        kind: "notFound",
      })
    }))

  test("a postponed run's waiting jobs follow the account's NEXT pass, so cancelling any of them stops that pass", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const requestResult = await request(tx, workspaceId, accountId, at(1))
      const claim = await advertisingSyncRepository.claimRun(
        {
          advertisingAccountId: accountId,
          queueToken: (requestResult as { queueToken: string }).queueToken,
          claimToken: "w",
          now: at(2),
        },
        tx,
      )
      const pass = {
        workspaceId,
        advertisingAccountId: accountId,
        claimToken: "w",
        generation: claim?.generation ?? 0,
      }
      await advertisingSyncRepository.startJobs({ ...pass, now: at(2) }, tx)
      await advertisingSyncRepository.settleRun(
        {
          ...pass,
          now: at(3),
          outcome: { kind: "later", nextSyncAt: at(15) },
          lostAccessCategory: null,
          jobSettlement: { status: "requeued" },
        },
        tx,
      )
      const waiting = await findSyncJob(
        tx,
        (requestResult as { jobId: string }).jobId,
      )
      expect(waiting).toMatchObject({ status: "queued", queueToken: null })
      // The scanner issues the replacement pass: the waiting job is tied to ITS token.
      const [next] = await queue(tx, at(20), accountId)
      expect(
        (await findSyncJob(tx, (requestResult as { jobId: string }).jobId))
          ?.queueToken,
      ).toBe(next?.queueToken)
      const cancelled = await advertisingSyncRepository.cancelJob(
        {
          workspaceId,
          id: (requestResult as { jobId: string }).jobId,
          now: at(21),
        },
        tx,
      )
      expect(cancelled).toEqual({
        kind: "cancelled",
        removedToken: next?.queueToken,
      })
      expect((await findSyncState(tx, accountId))?.status).toBe("idle")
    }))

  test("a worker that lost the run cannot start its successor's waiting jobs again", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const [firstQueued] = await queue(tx, at(1), accountId)
      const old = await advertisingSyncRepository.claimRun(
        {
          advertisingAccountId: accountId,
          queueToken: firstQueued?.queueToken as string,
          claimToken: "old",
          now: at(1),
        },
        tx,
      )
      const [taken] = await queue(tx, at(31), accountId)
      await advertisingSyncRepository.claimRun(
        {
          advertisingAccountId: accountId,
          queueToken: taken?.queueToken as string,
          claimToken: "new",
          now: at(31),
        },
        tx,
      )
      const [job] = await tx
        .insert(schema.advertisingSyncJobModel)
        .values({
          workspaceId,
          advertisingAccountId: accountId,
          kind: "inventory",
          status: "queued",
        })
        .returning({ id: schema.advertisingSyncJobModel.id })
      const started = await advertisingSyncRepository.startJobs(
        {
          workspaceId,
          advertisingAccountId: accountId,
          claimToken: "old",
          generation: old?.generation ?? 0,
          now: at(32),
        },
        tx,
      )
      expect(started).toBe(false)
      expect((await findSyncJob(tx, job?.id as string))?.status).toBe("queued")
    }))

  test("retiring a pass nobody will run drops its token and cancels its jobs; the resumed work gets a fresh token", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const requestResult = await request(tx, workspaceId, accountId, at(1))
      await advertisingSyncRepository.retirePass(
        {
          workspaceId,
          advertisingAccountId: accountId,
          queueToken: (requestResult as { queueToken: string }).queueToken,
          now: at(2),
        },
        tx,
      )
      expect(await findSyncState(tx, accountId)).toMatchObject({
        status: "idle",
        queueToken: null,
        nextSyncAt: null,
      })
      expect(
        (await findSyncJob(tx, (requestResult as { jobId: string }).jobId))
          ?.status,
      ).toBe("cancelled")
      const resumed = await request(tx, workspaceId, accountId, at(30))
      expect(resumed.kind).toBe("queued")
      expect((resumed as { queueToken: string }).queueToken).not.toBe(
        (requestResult as { queueToken: string }).queueToken,
      )
    }))

  test("a pass already replaced by another token is not retired by an old job, and the newer pass's jobs are left waiting", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const requestResult = await request(tx, workspaceId, accountId, at(1))
      await advertisingSyncRepository.retirePass(
        {
          workspaceId,
          advertisingAccountId: accountId,
          queueToken: "an-older-token",
          now: at(2),
        },
        tx,
      )
      expect((await findSyncState(tx, accountId))?.queueToken).toBe(
        (requestResult as { queueToken: string }).queueToken,
      )
      expect(
        await findSyncJob(tx, (requestResult as { jobId: string }).jobId),
      ).toMatchObject({ status: "queued", finishedAt: null })
    }))

  test("a pass that read the account stores the cadence it was replanned to; a null one leaves the row waiting with no next time", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const settleWithCadence = async (
        minute: number,
        cadenceMinutes: number | null,
      ) => {
        const [queued] = await queue(tx, at(minute), accountId)
        const claimToken = `c${minute}`
        const claim = await advertisingSyncRepository.claimRun(
          {
            advertisingAccountId: accountId,
            queueToken: queued?.queueToken as string,
            claimToken,
            now: at(minute),
          },
          tx,
        )
        await advertisingSyncRepository.settleRun(
          {
            workspaceId,
            advertisingAccountId: accountId,
            claimToken,
            generation: claim?.generation as number,
            now: at(minute + 1),
            outcome: {
              kind: "success",
              objectCount: 3,
              nextSyncAt: cadenceMinutes === null ? null : at(minute + 1441),
              cadenceMinutes,
            },
            lostAccessCategory: null,
            jobSettlement: null,
          },
          tx,
        )
      }
      await settleWithCadence(1, 1440)
      expect(await findSyncState(tx, accountId)).toMatchObject({
        cadenceMinutes: 1440,
        nextSyncAt: at(1442),
      })
      await settleWithCadence(1442, null)
      expect(await findSyncState(tx, accountId)).toMatchObject({
        status: "idle",
        cadenceMinutes: null,
        nextSyncAt: null,
      })
      expect(await queue(tx, at(5000), accountId)).toHaveLength(0)
    }))

  test("the health read finds the accounts whose jobs still wait, also when a postponed pass left the row idle", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      expect(
        await advertisingSyncRepository.listAccountIdsWithOpenJobs(
          { workspaceId },
          tx,
        ),
      ).toEqual(new Set())
      await request(tx, workspaceId, accountId, at(1))
      const claim = await advertisingSyncRepository.claimRun(
        {
          advertisingAccountId: accountId,
          queueToken: (await findSyncState(tx, accountId))
            ?.queueToken as string,
          claimToken: "c1",
          now: at(2),
        },
        tx,
      )
      const pass = {
        workspaceId,
        advertisingAccountId: accountId,
        claimToken: "c1",
        generation: claim?.generation as number,
      }
      await advertisingSyncRepository.startJobs({ ...pass, now: at(2) }, tx)
      await advertisingSyncRepository.settleRun(
        {
          ...pass,
          now: at(3),
          outcome: { kind: "later", nextSyncAt: at(10) },
          lostAccessCategory: null,
          jobSettlement: { status: "requeued" },
        },
        tx,
      )
      expect((await findSyncState(tx, accountId))?.status).toBe("idle")
      expect(
        await advertisingSyncRepository.listAccountIdsWithOpenJobs(
          { workspaceId },
          tx,
        ),
      ).toEqual(new Set([accountId]))
    }))

  test("jobs waiting for a switched-off network are cancelled, but never ones with a pass queued or running, nor on a network still on", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const old = new Date(T0.getTime() - 3 * 60 * MINUTE_MS)
      const [stranded] = await tx
        .insert(schema.advertisingSyncJobModel)
        .values({
          workspaceId,
          advertisingAccountId: accountId,
          kind: "inventory",
          status: "queued",
          updatedAt: old,
        })
        .returning({ id: schema.advertisingSyncJobModel.id })
      const retentionInput = { before: at(-60), now: at(0), limit: 100 }
      expect(
        await advertisingSyncRepository.cancelStrandedJobs(
          { ...retentionInput, networks: ["google"] },
          tx,
        ),
      ).toBe(0)
      await tx
        .update(schema.advertisingSyncStateModel)
        .set({ status: "queued", queueToken: "t" })
        .where(
          eq(schema.advertisingSyncStateModel.advertisingAccountId, accountId),
        )
      expect(
        await advertisingSyncRepository.cancelStrandedJobs(
          { ...retentionInput, networks: ["meta"] },
          tx,
        ),
      ).toBe(0)
      await tx
        .update(schema.advertisingSyncStateModel)
        .set({ status: "idle", queueToken: null })
        .where(
          eq(schema.advertisingSyncStateModel.advertisingAccountId, accountId),
        )
      expect(
        await advertisingSyncRepository.cancelStrandedJobs(
          { ...retentionInput, networks: ["meta"] },
          tx,
        ),
      ).toBe(1)
      expect((await findSyncJob(tx, stranded?.id as string))?.status).toBe(
        "cancelled",
      )
    }))

  test("jobs of a parked account (its network is off for the workspace) are cancelled even while the network is on elsewhere", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const old = new Date(T0.getTime() - 3 * 60 * MINUTE_MS)
      const [stranded] = await tx
        .insert(schema.advertisingSyncJobModel)
        .values({
          workspaceId,
          advertisingAccountId: accountId,
          kind: "inventory",
          status: "queued",
          updatedAt: old,
        })
        .returning({ id: schema.advertisingSyncJobModel.id })
      const retentionInput = {
        before: at(-60),
        now: at(0),
        limit: 100,
        networks: [],
      }
      // Still scheduled: nothing is stranded yet.
      expect(
        await advertisingSyncRepository.cancelStrandedJobs(retentionInput, tx),
      ).toBe(0)
      await tx
        .update(schema.advertisingSyncStateModel)
        .set({ nextSyncAt: null })
        .where(
          eq(schema.advertisingSyncStateModel.advertisingAccountId, accountId),
        )
      expect(
        await advertisingSyncRepository.cancelStrandedJobs(retentionInput, tx),
      ).toBe(1)
      expect((await findSyncJob(tx, stranded?.id as string))?.status).toBe(
        "cancelled",
      )
    }))

  test("retention does not starve: parents that keep children never fill the batch, so a childless expired parent behind them is deleted", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const old = new Date(T0.getTime() - 200 * 24 * 60 * MINUTE_MS)
      const older = new Date(old.getTime() - 1000)
      const campaigns = await tx
        .insert(schema.advertisingCampaignModel)
        .values(
          ["with-ad-1", "with-ad-2", "with-ad-3", "childless"].map(
            (key, index) => ({
              workspaceId,
              advertisingAccountId: accountId,
              campaignKey: key,
              // The three that keep children are the OLDEST: an unfiltered batch of 2 would take them.
              tombstonedAt: index < 3 ? older : old,
            }),
          ),
        )
        .returning({
          id: schema.advertisingCampaignModel.id,
          key: schema.advertisingCampaignModel.campaignKey,
        })
      const [adSet] = await tx
        .insert(schema.advertisingAdSetModel)
        .values({
          workspaceId,
          advertisingAccountId: accountId,
          advertisingCampaignId: campaigns[0]?.id as string,
          adSetKey: "s",
          campaignKey: "with-ad-1",
        })
        .returning({ id: schema.advertisingAdSetModel.id })
      for (const campaign of campaigns.slice(0, 3)) {
        await tx.insert(schema.advertisingAdModel).values({
          workspaceId,
          network: "meta",
          adKey: `ad-${campaign.key}`,
          advertisingAccountId: accountId,
          advertisingCampaignId: campaign.id,
          advertisingAdSetId: adSet?.id as string,
          campaignKey: campaign.key,
          adSetKey: "s",
        })
      }
      const deleted = await advertisingSyncRepository.deleteTombstoned(
        { before: T0, limit: 2 },
        tx,
      )
      expect(deleted).toBe(1)
      const remainingCampaigns = await tx
        .select({ key: schema.advertisingCampaignModel.campaignKey })
        .from(schema.advertisingCampaignModel)
        .where(
          eq(schema.advertisingCampaignModel.advertisingAccountId, accountId),
        )
      expect(remainingCampaigns.map((row) => row.key).sort()).toEqual([
        "with-ad-1",
        "with-ad-2",
        "with-ad-3",
      ])
    }))

  test("account deletion reports its progress apart from being done: a slice that removed rows is progress even when the account is not gone", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      await markAccountDeleted(tx, accountId)
      const [campaign] = await tx
        .insert(schema.advertisingCampaignModel)
        .values({
          workspaceId,
          advertisingAccountId: accountId,
          campaignKey: "c",
        })
        .returning({ id: schema.advertisingCampaignModel.id })
      const [adSet] = await tx
        .insert(schema.advertisingAdSetModel)
        .values({
          workspaceId,
          advertisingAccountId: accountId,
          advertisingCampaignId: campaign?.id as string,
          adSetKey: "s",
          campaignKey: "c",
        })
        .returning({ id: schema.advertisingAdSetModel.id })
      await tx.insert(schema.advertisingAdModel).values(
        Array.from({ length: 5 }, (_, i) => ({
          workspaceId,
          network: "meta" as const,
          adKey: `a${i}`,
          advertisingAccountId: accountId,
          advertisingCampaignId: campaign?.id as string,
          advertisingAdSetId: adSet?.id as string,
          campaignKey: "c",
          adSetKey: "s",
        })),
      )
      const first = await advertisingSyncRepository.deleteAccountSlice(
        {
          workspaceId,
          advertisingAccountId: accountId,
          limit: 2,
          ...deletionCutoff,
        },
        tx,
      )
      expect(first.gone).toBe(false)
      expect(first.deleted).toBeGreaterThan(0)
      let last = first
      for (let i = 0; i < 10 && !last.gone; i += 1) {
        last = await advertisingSyncRepository.deleteAccountSlice(
          {
            workspaceId,
            advertisingAccountId: accountId,
            limit: 2,
            ...deletionCutoff,
          },
          tx,
        )
      }
      expect(last.gone).toBe(true)
    }))

  test("the credential's consumers are counted from active accounts, so a workspace discovered first on a cold start counts itself", () =>
    run(async ({ tx }) => {
      // The workspace of `run` has one active Meta account and no sync state of its own to count.
      await tx.delete(schema.advertisingSyncStateModel)
      expect(
        await advertisingInventoryRepository.countSyncingWorkspaces(
          { network: "meta", credentialId: "cred-1" },
          tx,
        ),
      ).toBeGreaterThanOrEqual(1)
    }))

  test("fleet metrics count the states and the accounts that never synced", () =>
    run(async ({ tx, accountId }) => {
      await queue(tx, at(1), accountId)
      const metrics = await advertisingSyncRepository.getFleetMetrics(
        { now: at(2), staleBefore: at(-60) },
        tx,
      )
      expect(metrics?.queued).toBeGreaterThanOrEqual(1)
      expect(metrics?.neverSynced).toBeGreaterThanOrEqual(1)
    }))

  test("the retention loop drains thousands of old jobs in bounded calls until nothing is left", () =>
    run(async ({ tx, workspaceId, accountId }) => {
      const old = new Date(T0.getTime() - 30 * 24 * 60 * MINUTE_MS)
      const rows = Array.from({ length: 1300 }, () => ({
        workspaceId,
        advertisingAccountId: accountId,
        kind: "inventory" as const,
        status: "succeeded" as const,
        createdAt: old,
      }))
      for (let from = 0; from < rows.length; from += 500) {
        await tx
          .insert(schema.advertisingSyncJobModel)
          .values(rows.slice(from, from + 500))
      }
      const batches: number[] = []
      for (;;) {
        const deleted = await advertisingSyncRepository.deleteOldJobs(
          { before: at(0), limit: 500 },
          tx,
        )
        if (deleted === 0) {
          break
        }
        batches.push(deleted)
      }
      expect(batches).toEqual([500, 500, 300])
    }))
})

describe.skipIf(!realDatabaseUrl())("advertising discovery claims", () => {
  const seedDiscoveryRows = async (tx: Tx) => {
    const { workspaceId } = await seedOwnerWorkspace(tx, {
      prefix: "ads-discovery",
      suffix: String(Date.now()),
    })
    for (const [kind, id] of [
      ["facebookAdsWorkspace", "1"],
      ["messagingAdsConnection", "2"],
    ] as const) {
      await tx.insert(schema.advertisingAuthorizationDiscoveryModel).values({
        workspaceId,
        network: "meta",
        authorizationKind: kind,
        authorizationId: id,
        nextDiscoveryAt: T0,
      })
    }
    return workspaceId
  }

  const listDiscoveryRows = (tx: Tx, workspaceId: string) =>
    tx
      .select()
      .from(schema.advertisingAuthorizationDiscoveryModel)
      .where(
        eq(
          schema.advertisingAuthorizationDiscoveryModel.workspaceId,
          workspaceId,
        ),
      )

  test("a workspace is discovered once: all its authorization rows move together under one token, and a second scan queues nothing", () =>
    withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedDiscoveryRows(tx)
      const first = (
        await advertisingDiscoveryRepository.queueDue(
          { limit: 100, now: at(1) },
          tx,
        )
      ).filter((row) => row.workspaceId === workspaceId)
      expect(first).toHaveLength(1)
      const rows = await listDiscoveryRows(tx, workspaceId)
      expect(new Set(rows.map((row) => row.claimToken))).toEqual(
        new Set([first[0]?.token]),
      )
      expect(rows.every((row) => row.status === "queued")).toBe(true)
      const second = (
        await advertisingDiscoveryRepository.queueDue(
          { limit: 100, now: at(2) },
          tx,
        )
      ).filter((row) => row.workspaceId === workspaceId)
      expect(second).toHaveLength(0)
    }))

  test("only the job with the token claims; a takeover issues a new token and the old run is fenced out of every write", () =>
    withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedDiscoveryRows(tx)
      const [queued] = (
        await advertisingDiscoveryRepository.queueDue(
          { limit: 100, now: at(1) },
          tx,
        )
      ).filter((row) => row.workspaceId === workspaceId)
      const token = queued?.token as string
      expect(
        await advertisingDiscoveryRepository.claim(
          { workspaceId, token: "wrong", now: at(1) },
          tx,
        ),
      ).toBe(false)
      expect(
        await advertisingDiscoveryRepository.claim(
          { workspaceId, token, now: at(1) },
          tx,
        ),
      ).toBe(true)
      expect(
        await advertisingDiscoveryRepository.claim(
          { workspaceId, token, now: at(1) },
          tx,
        ),
      ).toBe(false)
      expect(
        await advertisingDiscoveryRepository.lockClaimedRows(
          { workspaceId, token },
          tx,
        ),
      ).toBe(true)
      // The worker stops heartbeating; the scanner re-queues the workspace with a new token.
      const [taken] = (
        await advertisingDiscoveryRepository.queueDue(
          { limit: 100, now: at(40) },
          tx,
        )
      ).filter((row) => row.workspaceId === workspaceId)
      expect(taken?.token).not.toBe(token)
      expect(
        await advertisingDiscoveryRepository.lockClaimedRows(
          { workspaceId, token },
          tx,
        ),
      ).toBe(false)
      expect(
        await advertisingDiscoveryRepository.heartbeat(
          { workspaceId, token, now: at(41) },
          tx,
        ),
      ).toBe(false)
      expect(
        await advertisingDiscoveryRepository.finish(
          { workspaceId, token, now: at(41), nextDiscoveryAt: at(500) },
          tx,
        ),
      ).toBe(false)
      expect(
        await advertisingDiscoveryRepository.claim(
          { workspaceId, token: taken?.token as string, now: at(41) },
          tx,
        ),
      ).toBe(true)
    }))

  test("a new authorization row never invalidates a healthy running discovery; it is queued after the run ends", () =>
    withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedDiscoveryRows(tx)
      const [queued] = (
        await advertisingDiscoveryRepository.queueDue(
          { limit: 100, now: at(1) },
          tx,
        )
      ).filter((row) => row.workspaceId === workspaceId)
      const token = queued?.token as string
      await advertisingDiscoveryRepository.claim(
        { workspaceId, token, now: at(1) },
        tx,
      )
      await advertisingDiscoveryRepository.heartbeat(
        { workspaceId, token, now: at(9) },
        tx,
      )
      // Maintenance seeds a third connection, due now, while the run is healthy.
      await tx.insert(schema.advertisingAuthorizationDiscoveryModel).values({
        workspaceId,
        network: "meta",
        authorizationKind: "tiktokAds",
        authorizationId: "3",
        nextDiscoveryAt: at(10),
      })
      const queuedDuringRun = (
        await advertisingDiscoveryRepository.queueDue(
          { limit: 100, now: at(10) },
          tx,
        )
      ).filter((row) => row.workspaceId === workspaceId)
      expect(queuedDuringRun).toHaveLength(0)
      expect(
        await advertisingDiscoveryRepository.lockClaimedRows(
          { workspaceId, token },
          tx,
        ),
      ).toBe(true)
      expect(
        await advertisingDiscoveryRepository.finish(
          { workspaceId, token, now: at(11), nextDiscoveryAt: at(400) },
          tx,
        ),
      ).toBe(true)
      const queuedAfterRun = (
        await advertisingDiscoveryRepository.queueDue(
          { limit: 100, now: at(12) },
          tx,
        )
      ).filter((row) => row.workspaceId === workspaceId)
      expect(queuedAfterRun).toHaveLength(1)
    }))

  test("two scanners racing for a workspace queue it once", async () => {
    const { workspaceId } = await seedOwnerWorkspace(db, {
      prefix: "ads-disc-race",
      suffix: String(Date.now()),
    })
    try {
      for (const [kind, id] of [
        ["facebookAdsWorkspace", "1"],
        ["messagingAdsConnection", "2"],
      ] as const) {
        await db.insert(schema.advertisingAuthorizationDiscoveryModel).values({
          workspaceId,
          network: "meta",
          authorizationKind: kind,
          authorizationId: id,
          nextDiscoveryAt: T0,
        })
      }
      const results = await Promise.all([
        advertisingDiscoveryRepository.queueDue({ limit: 100, now: at(1) }, db),
        advertisingDiscoveryRepository.queueDue({ limit: 100, now: at(1) }, db),
      ])
      const queuedForWorkspace = results
        .flat()
        .filter((row) => row.workspaceId === workspaceId)
      expect(queuedForWorkspace).toHaveLength(1)
    } finally {
      await db
        .delete(schema.workspaceModel)
        .where(eq(schema.workspaceModel.id, workspaceId))
    }
  })

  test("finishing returns the rows to waiting until the next discovery time", () =>
    withRolledBackTransaction(db, async (tx) => {
      const workspaceId = await seedDiscoveryRows(tx)
      const [queued] = (
        await advertisingDiscoveryRepository.queueDue(
          { limit: 100, now: at(1) },
          tx,
        )
      ).filter((row) => row.workspaceId === workspaceId)
      const token = queued?.token as string
      await advertisingDiscoveryRepository.claim(
        { workspaceId, token, now: at(1) },
        tx,
      )
      expect(
        await advertisingDiscoveryRepository.finish(
          { workspaceId, token, now: at(2), nextDiscoveryAt: at(400) },
          tx,
        ),
      ).toBe(true)
      const rows = await listDiscoveryRows(tx, workspaceId)
      expect(
        rows.every((row) => row.status === "idle" && row.claimToken === null),
      ).toBe(true)
    }))
})

describe.skipIf(!realDatabaseUrl())(
  "advertising cleanup against concurrent writers",
  () => {
    test("a child being inserted under a parent (uncommitted, on another connection) keeps the parent and the account: neither is deleted under it", async () => {
      // Committed fixture: the writer and the cleaner are two connections.
      const { workspaceId } = await seedOwnerWorkspace(db, {
        prefix: "ads-race",
        suffix: String(Date.now()),
      })
      try {
        const [stored] =
          await advertisingInventoryRepository.upsertSeenAccounts(
            {
              credentialId: "cred-1",
              workspaceId,
              network: "meta",
              generation: 1,
              now: T0,
              accounts: [
                {
                  accountKey: "act_race",
                  name: null,
                  currency: "USD",
                  timezone: "UTC",
                  status: "active",
                  providerStatus: null,
                  lifecycle: "active",
                },
              ],
            },
            db,
          )
        const accountId = stored?.id as string
        await markAccountDeleted(db, accountId)
        const [campaign] = await db
          .insert(schema.advertisingCampaignModel)
          .values({
            workspaceId,
            advertisingAccountId: accountId,
            campaignKey: "c1",
            tombstonedAt: new Date(T0.getTime() - 200 * 24 * 60 * MINUTE_MS),
          })
          .returning({ id: schema.advertisingCampaignModel.id })
        const old = new Date(T0.getTime() - 200 * 24 * 60 * MINUTE_MS)
        const [adSet] = await db
          .insert(schema.advertisingAdSetModel)
          .values({
            workspaceId,
            advertisingAccountId: accountId,
            advertisingCampaignId: campaign?.id as string,
            adSetKey: "s1",
            campaignKey: "c1",
            tombstonedAt: old,
          })
          .returning({ id: schema.advertisingAdSetModel.id })

        await db.transaction(async (writer) => {
          // The writer's insert takes a share lock on its parents (the foreign keys) and is not committed yet.
          await writer.insert(schema.advertisingAdModel).values({
            workspaceId,
            network: "meta",
            adKey: "a-new",
            advertisingAccountId: accountId,
            advertisingCampaignId: campaign?.id as string,
            advertisingAdSetId: adSet?.id as string,
            campaignKey: "c1",
            adSetKey: "s1",
          })
          const deleted = await advertisingSyncRepository.deleteTombstoned(
            { before: T0, limit: 100 },
            db,
          )
          expect(deleted).toBe(0)
          // The account is locked by the writer too: the cleanup answers "not yet", never deletes under it.
          expect(
            (
              await advertisingSyncRepository.deleteAccountSlice(
                {
                  workspaceId,
                  advertisingAccountId: accountId,
                  limit: 100,
                  ...deletionCutoff,
                },
                db,
              )
            ).gone,
          ).toBe(false)
        })
        // Committed: the ad exists, so the tombstoned ad set and campaign still stay.
        expect(
          await advertisingSyncRepository.deleteTombstoned(
            { before: T0, limit: 100 },
            db,
          ),
        ).toBe(0)
        const remainingRows = await db
          .select({ id: schema.advertisingAdSetModel.id })
          .from(schema.advertisingAdSetModel)
          .where(
            eq(schema.advertisingAdSetModel.advertisingAccountId, accountId),
          )
        expect(remainingRows).toHaveLength(1)
        // The account goes only when it is really empty.
        let gone = false
        for (let call = 0; call < 10 && !gone; call += 1) {
          gone = (
            await advertisingSyncRepository.deleteAccountSlice(
              {
                workspaceId,
                advertisingAccountId: accountId,
                limit: 100,
                ...deletionCutoff,
              },
              db,
            )
          ).gone
        }
        expect(gone).toBe(true)
      } finally {
        await db
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, workspaceId))
      }
    })
  },
)

describe.skipIf(!realDatabaseUrl())(
  "advertising inventory runs on separate connections",
  () => {
    test("cancelling a request while another asks for the same pass never strands the new request, and never deadlocks", async () => {
      const { workspaceId } = await seedOwnerWorkspace(db, {
        prefix: "ads-cancel-race",
        suffix: String(Date.now()),
      })
      try {
        const [stored] =
          await advertisingInventoryRepository.upsertSeenAccounts(
            {
              credentialId: "cred-1",
              workspaceId,
              network: "meta",
              generation: 1,
              now: T0,
              accounts: [
                {
                  accountKey: "act_cancel_race",
                  name: null,
                  currency: "USD",
                  timezone: "UTC",
                  status: "active",
                  providerStatus: null,
                  lifecycle: "active",
                },
              ],
            },
            db,
          )
        const accountId = stored?.id as string
        await advertisingInventoryRepository.ensureSyncStates(
          {
            workspaceId,
            states: [
              {
                advertisingAccountId: accountId,
                cadenceMinutes: 60,
                nextSyncAt: at(600),
              },
            ],
          },
          db,
        )
        const requestPassAt = (now: Date) =>
          advertisingSyncRepository.requestPass(
            {
              workspaceId,
              advertisingAccountId: accountId,
              requestedBy: "t1",
              now,
              cooldownMs: 0,
              queueExpiresAt: queuedUntil(now),
            },
            db,
          )
        for (let round = 0; round < 15; round += 1) {
          const first = await requestPassAt(at(round * 10))
          if (first.kind !== "queued" && first.kind !== "joined") {
            throw new Error(`unexpected ${first.kind}`)
          }
          const [, second] = await Promise.all([
            advertisingSyncRepository.cancelJob(
              { workspaceId, id: first.jobId, now: at(round * 10 + 1) },
              db,
            ),
            requestPassAt(at(round * 10 + 2)),
          ])
          if (second.kind !== "queued" && second.kind !== "joined") {
            throw new Error(`unexpected ${second.kind}`)
          }
          // Whatever the order, the second request's pass is the one the state holds.
          const [state] = await db
            .select()
            .from(schema.advertisingSyncStateModel)
            .where(
              eq(
                schema.advertisingSyncStateModel.advertisingAccountId,
                accountId,
              ),
            )
          expect(state?.status).toBe("queued")
          expect(state?.queueToken).toBe(second.queueToken)
          const [job] = await db
            .select()
            .from(schema.advertisingSyncJobModel)
            .where(eq(schema.advertisingSyncJobModel.id, second.jobId))
          expect(job).toMatchObject({
            status: "queued",
            queueToken: second.queueToken,
          })
          await advertisingSyncRepository.cancelJob(
            { workspaceId, id: second.jobId, now: at(round * 10 + 3) },
            db,
          )
        }
      } finally {
        await db
          .delete(schema.workspaceModel)
          .where(eq(schema.workspaceModel.id, workspaceId))
      }
    })
  },
)
