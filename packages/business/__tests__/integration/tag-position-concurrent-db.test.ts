// @vitest-environment node

/**
 * Two members move the same tag at the same time against a real database:
 * each move is decided from the position stored when it runs, never from a
 * stale read, so the results are the same as running them one after the other
 * and the positions stay 1..N. Commits for real, so each test deletes its
 * workspace afterwards.
 */

import { and, asc, db, eq, isNull } from "@chatbotx.io/database/client"
import {
  tagModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
import { afterEach, describe, expect, test, vi } from "vitest"

/** The shared Vitest preset uses a non-routable port so DB suites self-skip. */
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

const { tagService } = await import("../../src/tag/service")

const databaseUrl = realDatabaseUrl()

const ROUNDS = 5

describe.skipIf(!databaseUrl)("concurrent tag moves", () => {
  const created: { workspaceId: string; userId: string }[] = []

  afterEach(async () => {
    for (const { workspaceId, userId } of created.splice(0)) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const seedWorkspace = async () => {
    const suffix = createId()
    const [owner] = await db
      .insert(userModel)
      .values({ email: `tag-position-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `tag-position-${suffix}`, ownerId: owner.id })
      .returning({ id: workspaceModel.id })
    created.push({ workspaceId: workspace.id, userId: owner.id })
    const tags = await db
      .insert(tagModel)
      .values(
        ["a", "b", "c"].map((name, index) => ({
          id: createId(),
          name,
          position: index + 1,
          workspaceId: workspace.id,
        })),
      )
      .returning({ id: tagModel.id, name: tagModel.name })
    return { workspaceId: workspace.id, tags }
  }

  const positions = async (workspaceId: string) =>
    await db
      .select({ name: tagModel.name, position: tagModel.position })
      .from(tagModel)
      .where(
        and(eq(tagModel.workspaceId, workspaceId), isNull(tagModel.deletedAt)),
      )
      .orderBy(asc(tagModel.position))

  test("two moves of one tag give the results of running them in turn", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const { workspaceId, tags } = await seedWorkspace()
      const a = tags.find((tag) => tag.name === "a") as { id: string }

      const results = await Promise.all(
        [3, 2].map((position) =>
          tagService.update({ workspaceId, id: a.id }, { position }),
        ),
      )

      // Serially: 3 then 2 returns 3, 2; 2 then 3 returns 2, 3. A stale read
      // of the old position 1 made both return 3.
      expect(results.map((tag) => tag?.position).sort()).toEqual([2, 3])
      const final = await positions(workspaceId)
      expect(final.map((row) => row.position)).toEqual([1, 2, 3])
    }
  })
})
