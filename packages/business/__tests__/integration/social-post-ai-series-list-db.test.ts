// @vitest-environment node

/**
 * The AI series list and the idempotent create against a real Postgres: the
 * list pages by keyset with no row twice and never shows another workspace's
 * series, and one idempotency key stands for one request (a retry returns the
 * series, a different request is a conflict, two concurrent creates make one).
 * Commits for real, so every test deletes its workspace.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  inboxModel,
  publishDestinationModel,
  socialPostRecurrenceModel,
  socialPostTargetModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { afterEach, describe, expect, test, vi } from "vitest"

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
vi.mock("../../src/platform/settings", () => ({
  resolveWorkspaceAppUrl: async () => "https://app.test",
  resolveTenantSettings: async () => ({ storageUrl: "https://files.test" }),
}))

const { aiSeriesService } = await import(
  "../../src/social-post/ai-series.service"
)

const databaseUrl = realDatabaseUrl()

type Fixture = { destinationId: string; userId: string; workspaceId: string }

describe.skipIf(!databaseUrl)("AI series list and idempotency", () => {
  const created: Fixture[] = []

  const makeFixture = async (): Promise<Fixture> => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `ai-series-list-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `ai-series-list-${suffix}`, ownerId: user.id })
      .returning({ id: workspaceModel.id })
    const [inbox] = await db
      .insert(inboxModel)
      .values({
        channel: "messenger",
        name: "page",
        sourceId: `page-${suffix}`,
        workspaceId: workspace.id,
      })
      .returning({ id: inboxModel.id })
    const [destination] = await db
      .insert(publishDestinationModel)
      .values({
        inboxId: inbox.id,
        provider: "facebook",
        workspaceId: workspace.id,
      })
      .returning({ id: publishDestinationModel.id })
    const fixture = {
      destinationId: destination.id,
      userId: user.id,
      workspaceId: workspace.id,
    }
    created.push(fixture)
    return fixture
  }

  afterEach(async () => {
    for (const { workspaceId, userId } of created.splice(0)) {
      await db
        .delete(socialPostTargetModel)
        .where(eq(socialPostTargetModel.workspaceId, workspaceId))
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const schedule = { kind: "daily", time: "09:00" }
  const create = (
    fixture: Fixture,
    overrides: Partial<Parameters<typeof aiSeriesService.create>[0]> = {},
  ) =>
    aiSeriesService.create({
      createdById: fixture.userId,
      createdVia: "api",
      destinationIds: [fixture.destinationId],
      schedule,
      timezone: "UTC",
      topic: "Weekly coffee tips",
      workspaceId: fixture.workspaceId,
      ...overrides,
    })

  test("the list pages by keyset, newest first, two pages share no row, and another workspace's series never appears", async () => {
    const fixture = await makeFixture()
    const other = await makeFixture()
    const ids: string[] = []
    for (let index = 0; index < 5; index += 1) {
      ids.push((await create(fixture, { topic: `Topic ${index}` })).id)
    }
    await create(other)
    const { workspaceId } = fixture

    const first = await aiSeriesService.list({ limit: 3, workspaceId })
    const second = await aiSeriesService.list({
      cursor: first.nextCursor,
      limit: 3,
      workspaceId,
    })

    expect(first.items).toHaveLength(3)
    expect(second.items).toHaveLength(2)
    expect(second.nextCursor).toBeUndefined()
    const seen = [...first.items, ...second.items].map((item) => item.id)
    expect(seen).toEqual([...ids].reverse())
    expect(first.items[0]?.destinationIds).toEqual([fixture.destinationId])
  })

  test("the same key and request return the series; another topic, schedule or zone is a conflict; the retry needs no destinations", async () => {
    const fixture = await makeFixture()
    const first = await create(fixture, { idempotencyKey: "key-1" })
    const request = {
      idempotencyKey: "key-1",
      schedule,
      timezone: "UTC",
      topic: "Weekly coffee tips",
      workspaceId: fixture.workspaceId,
    }

    const replay = await aiSeriesService.replayOf({
      ...request,
      destinations: [fixture.destinationId],
    })

    expect(replay?.id).toBe(first.id)
    for (const change of [
      { topic: "Another topic" },
      { schedule: { kind: "daily", time: "10:00" } },
      { timezone: "Asia/Ho_Chi_Minh" },
    ]) {
      await expect(
        aiSeriesService.replayOf({ ...request, ...change }),
      ).rejects.toMatchObject({ code: "socialPostKeyConflict" })
    }
    // A page that no longer resolves cannot be compared: the retry still answers.
    await expect(
      aiSeriesService.replayOf({ ...request, destinations: ["999999999"] }),
    ).resolves.toMatchObject({ id: first.id })
    await expect(
      aiSeriesService.replayOf({ ...request, idempotencyKey: "never-used" }),
    ).resolves.toBeNull()
  })

  test("two concurrent creates with one key and different topics make one series and one conflict", async () => {
    const fixture = await makeFixture()

    const results = await Promise.allSettled([
      create(fixture, { idempotencyKey: "key-2", topic: "Topic A" }),
      create(fixture, { idempotencyKey: "key-2", topic: "Topic B" }),
    ])

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    const rejected = results.find((r) => r.status === "rejected")
    expect(rejected).toMatchObject({
      reason: { code: "socialPostKeyConflict" },
    })
    const rows = await db
      .select({ id: socialPostRecurrenceModel.id })
      .from(socialPostRecurrenceModel)
      .where(eq(socialPostRecurrenceModel.workspaceId, fixture.workspaceId))
    expect(rows).toHaveLength(1)
  })
})
