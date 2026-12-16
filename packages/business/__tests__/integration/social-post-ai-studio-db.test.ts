// @vitest-environment node

/**
 * `SocialPost.aiStudio` against a real Postgres: two screens writing different
 * keys at once both survive (the merge is one statement), a removal that
 * leaves nothing stores NULL, a conditional `guided` removal respects the
 * `savedAt` another tab wrote, a post edit drops the flow's copy, scheduling
 * clears the column, and a non-draft or oversized write is refused. Commits
 * for real, so every test deletes its workspace.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  inboxModel,
  publishDestinationModel,
  socialPostModel,
  socialPostTargetModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { MAX_AI_STUDIO_BYTES } from "@chatbotx.io/utils/post-ai-studio"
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
vi.mock("../../src/platform/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/platform/settings")>()),
  resolveTenantSettings: async () => ({ storageUrl: "https://files.test" }),
}))

const { socialPostAiStudioService } = await import(
  "../../src/social-post/ai-studio.service"
)
const { socialPostService } = await import("../../src/social-post/service")
const { socialPostScheduleService } = await import(
  "../../src/social-post/schedule.service"
)

const databaseUrl = realDatabaseUrl()
const HOUR_MS = 3_600_000

type Fixture = { destinationId: string; userId: string; workspaceId: string }

describe.skipIf(!databaseUrl)("post AI studio state on a real database", () => {
  const created: Fixture[] = []

  const makeFixture = async (): Promise<Fixture> => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `ai-studio-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `ai-studio-${suffix}`, ownerId: user.id })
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

  const draftOf = async (fixture: Fixture) =>
    await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [{ destinationId: fixture.destinationId }],
      text: "hello",
      workspaceId: fixture.workspaceId,
    })
  const storedOf = async (id: string) => {
    const [row] = await db
      .select({ aiStudio: socialPostModel.aiStudio })
      .from(socialPostModel)
      .where(eq(socialPostModel.id, id))
    return row?.aiStudio
  }
  const patch = (
    fixture: Fixture,
    id: string,
    change: Record<string, unknown>,
  ) =>
    socialPostAiStudioService.update({
      id,
      patch: change,
      workspaceId: fixture.workspaceId,
    })

  test("two patches on different keys at once both survive", async () => {
    const fixture = await makeFixture()
    const post = await draftOf(fixture)

    await Promise.all([
      patch(fixture, post.id, { productId: "9" }),
      patch(fixture, post.id, { prompt: "cà phê" }),
      patch(fixture, post.id, { mediaJobId: "5" }),
      patch(fixture, post.id, { carouselJobId: "6" }),
    ])

    expect(await storedOf(post.id)).toEqual({
      carouselJobId: "6",
      mediaJobId: "5",
      productId: "9",
      prompt: "cà phê",
    })
  })

  test("removing the last key stores NULL, and writing never bumps updatedAt", async () => {
    const fixture = await makeFixture()
    const post = await draftOf(fixture)
    const [before] = await db
      .select({ updatedAt: socialPostModel.updatedAt })
      .from(socialPostModel)
      .where(eq(socialPostModel.id, post.id))

    await patch(fixture, post.id, { aiFilled: true })
    await patch(fixture, post.id, { aiFilled: null })

    expect(await storedOf(post.id)).toBeNull()
    const [after] = await db
      .select({ updatedAt: socialPostModel.updatedAt })
      .from(socialPostModel)
      .where(eq(socialPostModel.id, post.id))
    expect(after?.updatedAt).toEqual(before?.updatedAt)
  })

  test("a conditional guided removal keeps a newer state another tab wrote", async () => {
    const fixture = await makeFixture()
    const post = await draftOf(fixture)
    const guided = {
      savedAt: 200,
      state: {
        destinationIds: [],
        furthestStep: 2,
        idea: null,
        media: [],
        missingFacts: [],
        opening: null,
        openings: [],
        step: 2,
        time: null,
        variants: [],
      },
    }
    await patch(fixture, post.id, { guided })

    await patch(fixture, post.id, { expectGuidedSavedAt: 100, guided: null })
    expect(await storedOf(post.id)).toMatchObject({ guided: { savedAt: 200 } })

    await patch(fixture, post.id, { expectGuidedSavedAt: 200, guided: null })
    expect(await storedOf(post.id)).toBeNull()
  })

  test("a conditional job removal keeps a newer job another tab wrote", async () => {
    const fixture = await makeFixture()
    const post = await draftOf(fixture)
    await patch(fixture, post.id, { mediaJobId: "200", prompt: "x" })

    await patch(fixture, post.id, {
      expectJobIds: { mediaJobId: "100" },
      mediaJobId: null,
    })
    expect(await storedOf(post.id)).toMatchObject({ mediaJobId: "200" })

    await patch(fixture, post.id, {
      expectJobIds: { mediaJobId: "200" },
      mediaJobId: null,
    })
    expect(await storedOf(post.id)).toEqual({ prompt: "x" })
  })

  test("an edit of the post drops the guided flow's copy and keeps the rest", async () => {
    const fixture = await makeFixture()
    const post = await draftOf(fixture)
    await patch(fixture, post.id, {
      guided: {
        savedAt: 1,
        state: {
          destinationIds: [],
          furthestStep: 1,
          idea: null,
          media: [],
          missingFacts: [],
          opening: null,
          openings: [],
          step: 1,
          time: null,
          variants: [],
        },
      },
      productId: "9",
    })

    await socialPostService.update({
      id: post.id,
      text: "changed in the composer",
      workspaceId: fixture.workspaceId,
    })

    expect(await storedOf(post.id)).toEqual({ productId: "9" })
  })

  test("scheduling the post clears the column; then only removals are accepted", async () => {
    const fixture = await makeFixture()
    const post = await draftOf(fixture)
    await patch(fixture, post.id, { productId: "9" })

    await socialPostScheduleService.schedule({
      id: post.id,
      plan: { scheduledAt: new Date(Date.now() + 24 * HOUR_MS) },
      workspaceId: fixture.workspaceId,
    })

    expect(await storedOf(post.id)).toBeNull()
    await expect(
      patch(fixture, post.id, { productId: "9" }),
    ).rejects.toMatchObject({ code: "socialPostNotDraft", httpStatusCode: 409 })
    await expect(patch(fixture, post.id, { productId: null })).resolves.toEqual(
      { aiStudio: null },
    )
  })

  test("a state over the cap is 422 and a post of another workspace is 404", async () => {
    const fixture = await makeFixture()
    const other = await makeFixture()
    const post = await draftOf(fixture)

    await expect(
      patch(fixture, post.id, { prompt: "x".repeat(MAX_AI_STUDIO_BYTES) }),
    ).rejects.toMatchObject({ httpStatusCode: 422 })
    await expect(
      patch(other, post.id, { aiFilled: true }),
    ).rejects.toMatchObject({ httpStatusCode: 404 })
    expect(await storedOf(post.id)).toBeNull()
  })
})
