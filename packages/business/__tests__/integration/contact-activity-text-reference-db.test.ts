// @vitest-environment node

/**
 * The text dictionary resolver against real PostgreSQL and Redis: one row per
 * value under concurrent writers, the approximate cap (never a lock, at most a
 * few rows over), a counter reseeded from the table, the table's count when
 * Redis fails, the purge fence, and the web touches recorded as activity.
 *
 * Skipped unless `DATABASE_URL` points at a reachable database; run it with
 * `pnpm --filter @chatbotx.io/business exec dotenv -e ../../.env -- vitest run
 * __tests__/integration/contact-activity-text-reference-db.test.ts`.
 * Every row is written under workspaces minted here and removed afterwards.
 */

import { db, eq, sql } from "@chatbotx.io/database/client"
import {
  contactModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { distributedStore } from "@chatbotx.io/redis"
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
  CONTACT_ACTIVITY_TEXT_REFERENCE_MAX_PER_WORKSPACE as CAP,
  contactActivityTextReferenceService,
} from "../../src/contact-activity/text-reference"
import { webTouchService } from "../../src/contact-activity/web-touch"

const databaseUrl = (() => {
  const url = process.env.DATABASE_URL
  try {
    return url && new URL(url).port !== "1" ? url : null
  } catch {
    return null
  }
})()

const countKey = (workspaceId: string) =>
  `contact-activity:text-reference-count:${workspaceId}`
const warningKey = (workspaceId: string) =>
  `contact-activity:text-reference-cap-warning:${workspaceId}`

describe.skipIf(!databaseUrl)("contact activity text dictionary", () => {
  const workspaceIds: string[] = []
  const ownerIds: string[] = []

  const newWorkspace = async (): Promise<string> => {
    const [owner] = await db
      .insert(userModel)
      .values({ email: `text-ref-${Date.now()}-${Math.random()}@example.test` })
      .returning({ id: userModel.id })
    ownerIds.push(owner.id)
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: "text-ref", ownerId: owner.id })
      .returning({ id: workspaceModel.id })
    workspaceIds.push(workspace.id)
    return workspace.id
  }

  const rowCount = async (workspaceId: string): Promise<number> => {
    const result = await db.execute<{ count: number }>(
      sql`SELECT count(*)::int AS "count" FROM "ContactActivityTextReference" WHERE "workspaceId" = ${workspaceId}::bigint`,
    )
    return result.rows[0]?.count ?? 0
  }

  const seedRows = async (workspaceId: string, count: number) => {
    await db.execute(sql`
      INSERT INTO "ContactActivityTextReference" ("workspaceId", "id", "referenceType", "value")
      SELECT ${workspaceId}::bigint, n, 'webPage', 'https://seed.test/' || n
      FROM generate_series(1, ${count}) AS n
    `)
  }

  const page = (path: string) => ({
    referenceType: "webPage" as const,
    value: `https://shop.test/${path}`,
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    if (workspaceIds.length === 0) {
      return
    }
    // One failing statement must not skip the cleanup of the others.
    const failures: unknown[] = []
    const attempt = async (cleanup: () => Promise<unknown>) => {
      try {
        await cleanup()
      } catch (error) {
        failures.push(error)
      }
    }
    for (const id of workspaceIds) {
      await attempt(() =>
        db.execute(
          sql`DELETE FROM "ContactActivity" WHERE "workspaceId" = ${id}::bigint`,
        ),
      )
      await attempt(() =>
        db.execute(
          sql`DELETE FROM "ContactActivityTextReference" WHERE "workspaceId" = ${id}::bigint`,
        ),
      )
      await attempt(() =>
        db.delete(contactModel).where(eq(contactModel.workspaceId, id)),
      )
      await attempt(() =>
        db.delete(workspaceModel).where(eq(workspaceModel.id, id)),
      )
      await attempt(() => distributedStore.delete(countKey(id)))
      await attempt(() => distributedStore.delete(warningKey(id)))
    }
    for (const id of ownerIds) {
      await attempt(() => db.delete(userModel).where(eq(userModel.id, id)))
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, "test cleanup failed")
    }
  })

  beforeAll(() => {
    expect(databaseUrl).not.toBeNull()
  })

  test("concurrent requests for the same new values yield one row each and the same ids", async () => {
    const workspaceId = await newWorkspace()
    const values = [
      page("a"),
      { referenceType: "webParam" as const, value: "utm_source=x" },
    ]

    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        contactActivityTextReferenceService.resolve({ values, workspaceId }),
      ),
    )

    expect(await rowCount(workspaceId)).toBe(2)
    const idsOf = (rows: (typeof results)[number]) =>
      rows.map((row) => `${row.referenceType}:${row.id}`).sort()
    for (const rows of results) {
      expect(idsOf(rows)).toEqual(idsOf(results[0] ?? []))
      expect(rows).toHaveLength(2)
    }
  })

  test("keeps each workspace's dictionary apart", async () => {
    const first = await newWorkspace()
    const second = await newWorkspace()

    const [a] = await contactActivityTextReferenceService.resolve({
      values: [page("same")],
      workspaceId: first,
    })
    const [b] = await contactActivityTextReferenceService.resolve({
      values: [page("same")],
      workspaceId: second,
    })

    expect(a?.id).not.toBe(b?.id)
    expect(await rowCount(first)).toBe(1)
    expect(await rowCount(second)).toBe(1)
  })

  test("a workspace that crossed the cap with concurrent writers ends at most one row per writer over, then refuses new values", async () => {
    const workspaceId = await newWorkspace()
    await seedRows(workspaceId, CAP - 1)
    await distributedStore.delete(countKey(workspaceId))
    const writers = 10

    const results = await Promise.all(
      Array.from({ length: writers }, (_, index) =>
        contactActivityTextReferenceService.resolve({
          values: [page(`race-${index}`)],
          workspaceId,
        }),
      ),
    )

    expect(results.every((rows) => rows.length === 1)).toBe(true)
    const rows = await rowCount(workspaceId)
    expect(rows).toBeGreaterThan(CAP - 1)
    expect(rows).toBeLessThanOrEqual(CAP - 1 + writers)

    const refused = await contactActivityTextReferenceService.resolve({
      values: [page("one-more")],
      workspaceId,
    })
    expect(refused).toEqual([])
    expect(await rowCount(workspaceId)).toBe(rows)

    // A value that already exists keeps working over the cap.
    const existing = await contactActivityTextReferenceService.resolve({
      values: [page("race-0")],
      workspaceId,
    })
    expect(existing).toHaveLength(1)
  })

  test("reseeds the counter from the table after its key is deleted", async () => {
    const workspaceId = await newWorkspace()
    await seedRows(workspaceId, 7)
    await distributedStore.delete(countKey(workspaceId))

    await contactActivityTextReferenceService.resolve({
      values: [page("fresh")],
      workspaceId,
    })

    expect(await distributedStore.getNumber(countKey(workspaceId))).toBe(8)
    expect(await rowCount(workspaceId)).toBe(8)
  })

  test("with Redis failing, the table's count still enforces the cap", async () => {
    const workspaceId = await newWorkspace()
    await seedRows(workspaceId, CAP)
    vi.spyOn(distributedStore, "getNumber").mockRejectedValue(
      new Error("redis down"),
    )
    vi.spyOn(distributedStore, "setNumberIfNotExists").mockRejectedValue(
      new Error("redis down"),
    )

    const refused = await contactActivityTextReferenceService.resolve({
      values: [page("over")],
      workspaceId,
    })

    expect(refused).toEqual([])
    expect(await rowCount(workspaceId)).toBe(CAP)
  })

  test("a workspace whose purge has started gets no new dictionary row", async () => {
    const workspaceId = await newWorkspace()
    await db.execute(
      sql`UPDATE "Workspace" SET "purgeStartedAt" = now() WHERE "id" = ${workspaceId}::bigint`,
    )

    const resolved = await contactActivityTextReferenceService.resolve({
      values: [page("late")],
      workspaceId,
    })

    expect(resolved).toEqual([])
    expect(await rowCount(workspaceId)).toBe(0)
  })

  test("records the resolved web touches as activity once, whatever the repeats", async () => {
    const workspaceId = await newWorkspace()
    const [contact] = await db
      .insert(contactModel)
      .values({ workspaceId })
      .returning({ id: contactModel.id })
    const url = "https://shop.test/pricing?utm_source=ads&gclid=1#top"
    const references = await webTouchService.resolve({ url, workspaceId })
    expect(references).toHaveLength(2)

    for (const occurredAt of [new Date("2026-12-02"), new Date("2026-12-01")]) {
      await db.transaction((tx) =>
        webTouchService.record({
          contactId: contact.id,
          occurredAt,
          references,
          tx,
          workspaceId,
        }),
      )
    }

    const activity = await db.execute<{
      referenceType: string
      firstOccurredAt: Date
    }>(sql`
      SELECT "referenceType", "firstOccurredAt"
      FROM "ContactActivity"
      WHERE "workspaceId" = ${workspaceId}::bigint AND "contactId" = ${contact.id}::bigint
        AND "activityType" = 'webPageVisited'
      ORDER BY "referenceType"
    `)
    expect(activity.rows.map((row) => row.referenceType)).toEqual([
      "webPage",
      "webParam",
    ])
    expect(
      activity.rows.every(
        (row) =>
          new Date(row.firstOccurredAt).getTime() === Date.parse("2026-12-01"),
      ),
    ).toBe(true)
  })
})
