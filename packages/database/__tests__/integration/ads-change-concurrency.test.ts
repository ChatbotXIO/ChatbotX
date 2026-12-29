// @vitest-environment node

/**
 * The write history under real concurrency (committed rows, several
 * connections): two callers with one key claim once, two recovery jobs take
 * different requests, a live call and the recovery job settling one row at the
 * same time end on the definite answer whichever order they run, and deleting
 * a workspace removes its history. Each test deletes what it created.
 * Skipped unless `DATABASE_URL` points at a reachable database.
 */

import { afterEach, describe, expect, test } from "vitest"
import { db, eq, inArray, sql } from "../../src/client"
import { SEND_ATTEMPTED_CODE } from "../../src/partials/ads-change"
import {
  type AdsChangeRowInput,
  adsChangeRepository,
} from "../../src/repositories/ads-change"
import {
  adsChangeModel,
  adsChangeRequestModel,
  userModel,
  workspaceModel,
} from "../../src/schema"
import { realDatabaseUrl } from "./database-url"

const workspaceIds: string[] = []
const userIds: string[] = []

afterEach(async () => {
  if (workspaceIds.length > 0) {
    await db
      .delete(workspaceModel)
      .where(inArray(workspaceModel.id, workspaceIds.splice(0)))
  }
  if (userIds.length > 0) {
    await db.delete(userModel).where(inArray(userModel.id, userIds.splice(0)))
  }
})

const seedWorkspace = async (): Promise<string> => {
  const suffix = `${Date.now()}${Math.floor(Math.random() * 100_000)}`
  const [user] = await db
    .insert(userModel)
    .values({ email: `ads-change-${suffix}@example.test` })
    .returning({ id: userModel.id })
  userIds.push(user?.id ?? "")
  const [workspace] = await db
    .insert(workspaceModel)
    .values({ name: `ads-change-${suffix}`, ownerId: user?.id ?? "" })
    .returning({ id: workspaceModel.id })
  workspaceIds.push(workspace?.id ?? "")
  return workspace?.id ?? ""
}

const scope = (workspaceId: string) => ({
  workspaceId,
  actorKind: "token" as const,
  actorId: "api-token:1",
  procedure: "ads.updateEntityStatus",
})

const intent = (rowIndex = 0): AdsChangeRowInput => ({
  rowIndex,
  network: "meta",
  adAccountKey: "act_1",
  level: "ad",
  objectKey: String(rowIndex + 11),
  field: "status",
  expected: "ACTIVE",
  target: "paused",
  observed: null,
  state: "unknown",
  code: SEND_ATTEMPTED_CODE,
})

describe.skipIf(!realDatabaseUrl())("ads change concurrency", () => {
  test("many callers with one key claim exactly once", async () => {
    const workspaceId = await seedWorkspace()
    const claims = await Promise.all(
      Array.from({ length: 12 }, () =>
        adsChangeRepository.claimRequest({
          ...scope(workspaceId),
          idempotencyKey: "same-key",
          fingerprint: "fp",
          payload: {},
        }),
      ),
    )
    expect(claims.filter((claim) => claim.kind === "claimed")).toHaveLength(1)
    expect(claims.filter((claim) => claim.kind === "existing")).toHaveLength(11)
    const stored = await db
      .select({ id: adsChangeRequestModel.id })
      .from(adsChangeRequestModel)
      .where(eq(adsChangeRequestModel.workspaceId, workspaceId))
    expect(stored).toHaveLength(1)
  })

  test("two recovery jobs at once take different requests", async () => {
    const workspaceId = await seedWorkspace()
    for (let index = 0; index < 6; index += 1) {
      await adsChangeRepository.claimRequest({
        ...scope(workspaceId),
        idempotencyKey: null,
        fingerprint: `fp-${index}`,
        payload: {},
      })
    }
    await db.execute(sql`
      UPDATE "AdsChangeRequest" SET "updatedAt" = now() - interval '1 hour'
      WHERE "workspaceId" = ${workspaceId}::bigint`)
    const staleBefore = new Date(Date.now() - 10 * 60_000)
    const [first, second] = await Promise.all([
      adsChangeRepository.takeForRecovery({ staleBefore, limit: 4 }),
      adsChangeRepository.takeForRecovery({ staleBefore, limit: 4 }),
    ])
    const ours = (taken: { workspaceId: string; id: string }[]) =>
      taken.filter((request) => request.workspaceId === workspaceId)
    const ids = [...ours(first), ...ours(second)].map((request) => request.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBeGreaterThan(0)
  })

  test.each([
    ["the live call settles first", false],
    ["the recovery job settles first", true],
  ])("%s: the row ends on the definite answer and the request is answered from it", async (_name, recoveryFirst) => {
    const workspaceId = await seedWorkspace()
    const claim = await adsChangeRepository.claimRequest({
      ...scope(workspaceId),
      idempotencyKey: null,
      fingerprint: "fp",
      payload: {},
    })
    if (claim.kind !== "claimed") {
      throw new Error("expected a claim")
    }
    const requestId = claim.request.id
    await adsChangeRepository.settleChanges({
      workspaceId,
      requestId,
      rows: [intent()],
    })
    const live = () =>
      adsChangeRepository.settleChanges({
        workspaceId,
        requestId,
        rows: [
          {
            ...intent(),
            state: "applied",
            code: null,
            observed: "PAUSED",
          },
        ],
      })
    const recovery = () =>
      adsChangeRepository.settleChanges({
        workspaceId,
        requestId,
        rows: [{ ...intent(), state: "unknown", code: "writeUnconfirmed" }],
      })
    if (recoveryFirst) {
      await recovery()
      await live()
    } else {
      await live()
      await recovery()
    }
    const answer = await adsChangeRepository.finishRequestFromRows({
      workspaceId,
      id: requestId,
      build: (rows) => ({ states: rows.map((row) => row.state) }),
    })
    expect(answer).toEqual({ states: ["applied"] })
  })

  test("both settling at the very same time still end applied", async () => {
    const workspaceId = await seedWorkspace()
    const claim = await adsChangeRepository.claimRequest({
      ...scope(workspaceId),
      idempotencyKey: null,
      fingerprint: "fp",
      payload: {},
    })
    if (claim.kind !== "claimed") {
      throw new Error("expected a claim")
    }
    const requestId = claim.request.id
    await adsChangeRepository.settleChanges({
      workspaceId,
      requestId,
      rows: [intent()],
    })
    await Promise.all([
      adsChangeRepository.settleChanges({
        workspaceId,
        requestId,
        rows: [
          { ...intent(), state: "applied", code: null, observed: "PAUSED" },
        ],
      }),
      adsChangeRepository.settleChanges({
        workspaceId,
        requestId,
        rows: [{ ...intent(), state: "unknown", code: "writeUnconfirmed" }],
      }),
    ])
    const [row] = await db
      .select({ state: adsChangeModel.state })
      .from(adsChangeModel)
      .where(eq(adsChangeModel.requestId, requestId))
    expect(row?.state).toBe("applied")
  })

  test("deleting a workspace removes its requests and changes", async () => {
    const workspaceId = await seedWorkspace()
    const claim = await adsChangeRepository.claimRequest({
      ...scope(workspaceId),
      idempotencyKey: "key",
      fingerprint: "fp",
      payload: {},
    })
    if (claim.kind !== "claimed") {
      throw new Error("expected a claim")
    }
    await adsChangeRepository.settleChanges({
      workspaceId,
      requestId: claim.request.id,
      rows: [intent()],
    })
    await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
    workspaceIds.splice(workspaceIds.indexOf(workspaceId), 1)
    const requests = await db
      .select({ id: adsChangeRequestModel.id })
      .from(adsChangeRequestModel)
      .where(eq(adsChangeRequestModel.id, claim.request.id))
    const changes = await db
      .select({ id: adsChangeModel.id })
      .from(adsChangeModel)
      .where(eq(adsChangeModel.requestId, claim.request.id))
    expect([requests.length, changes.length]).toEqual([0, 0])
  })
})
