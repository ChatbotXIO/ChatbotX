// @vitest-environment node

/**
 * The late attach of an AI file to a draft (`attachFinishedMediaToDraft`)
 * against a real Postgres: the file is attached to an untouched draft, never
 * over media the seller picked, and a seller's save that races the attach
 * never ends with both or with the AI file over the seller's.
 *
 * Commits for real, so every test deletes its workspace afterwards.
 */

import { db, eq } from "@chatbotx.io/database/client"
import { socialPostRepository } from "@chatbotx.io/database/repositories"
import {
  inboxModel,
  mediaLibraryFileModel,
  publishDestinationModel,
  socialPostTargetModel,
  userModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import { createId } from "@chatbotx.io/utils"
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
  resolveTenantSettings: async () => ({ storageUrl: "https://files.test" }),
}))
vi.mock("../../src/social-post/notify", () => ({
  emitSocialPostChanged: vi.fn().mockResolvedValue(undefined),
}))

const { socialPostService } = await import("../../src/social-post/service")
const { attachFinishedMediaToDraft } = await import(
  "../../src/social-post-ai/draft-post.service"
)

const databaseUrl = realDatabaseUrl()

type Fixture = {
  destinationId: string
  userId: string
  workspaceId: string
}

describe.skipIf(!databaseUrl)("attaching an AI file to a draft", () => {
  const created: Fixture[] = []

  const makeFixture = async (): Promise<Fixture> => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `attach-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `attach-${suffix}`, ownerId: user.id })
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
    const [binding] = await db
      .insert(publishDestinationModel)
      .values({
        inboxId: inbox.id,
        provider: "facebook" as const,
        workspaceId: workspace.id,
      })
      .returning({ id: publishDestinationModel.id })
    const fixture = {
      destinationId: binding.id,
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

  const makeFile = async (workspaceId: string, name: string) => {
    const [file] = await db
      .insert(mediaLibraryFileModel)
      .values({
        mimeType: "image/jpeg",
        name,
        path: `attach/${createId()}/${name}`,
        size: 10,
        workspaceId,
      })
      .returning({ id: mediaLibraryFileModel.id })
    return file.id
  }

  const makeDraft = async (fixture: Fixture): Promise<string> => {
    const post = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [
        { destinationId: fixture.destinationId, options: {}, text: "own text" },
      ],
      text: "hello",
      workspaceId: fixture.workspaceId,
    })
    return post.id
  }

  const jobFor = (fixture: Fixture, postId: string, fileId: string) => ({
    id: createId(),
    input: { attachToSocialPostId: postId },
    resultFileIds: [fileId],
    workspaceId: fixture.workspaceId,
  })

  const storedMedia = async (fixture: Fixture, postId: string) =>
    (
      await socialPostRepository.listPostMedia({
        postIds: [postId],
        workspaceId: fixture.workspaceId,
      })
    ).map((row) => row.mediaLibraryFileId)

  test("an untouched draft gets the file, and keeps its text and its destination", async () => {
    const fixture = await makeFixture()
    const postId = await makeDraft(fixture)
    const fileId = await makeFile(fixture.workspaceId, "ai.jpg")

    expect(
      await attachFinishedMediaToDraft(jobFor(fixture, postId, fileId)),
    ).toBe(true)

    const after = await socialPostService.get({
      id: postId,
      workspaceId: fixture.workspaceId,
    })
    expect(after.media.map((file) => file.mediaLibraryFileId)).toEqual([fileId])
    expect(after.targets).toHaveLength(1)
    expect(after.targets[0]?.textOverride).toBe("own text")
    expect(after.targets[0]?.contentType).not.toBe("text")
    expect(after.status).toBe("draft")
  })

  test("media the seller picked is never replaced", async () => {
    const fixture = await makeFixture()
    const postId = await makeDraft(fixture)
    const mine = await makeFile(fixture.workspaceId, "mine.jpg")
    const ai = await makeFile(fixture.workspaceId, "ai.jpg")
    await socialPostService.update({
      id: postId,
      media: [{ mediaLibraryFileId: mine }],
      workspaceId: fixture.workspaceId,
    })

    expect(await attachFinishedMediaToDraft(jobFor(fixture, postId, ai))).toBe(
      false,
    )
    expect(await storedMedia(fixture, postId)).toEqual([mine])
  })

  test("a seller's text-only save between the read and the write is never overwritten", async () => {
    const fixture = await makeFixture()
    const postId = await makeDraft(fixture)
    const ai = await makeFile(fixture.workspaceId, "ai.jpg")
    const read = await socialPostService.get({
      id: postId,
      workspaceId: fixture.workspaceId,
    })
    await socialPostService.update({
      id: postId,
      text: "seller edited this",
      workspaceId: fixture.workspaceId,
    })

    await expect(
      socialPostService.update({
        id: postId,
        media: [{ mediaLibraryFileId: ai }],
        onlyIfUnchangedSince: read.updatedAt,
        targets: read.targets.map((target) => ({
          destinationId: target.destination.id,
          options: target.options,
          text: target.textOverride,
        })),
        workspaceId: fixture.workspaceId,
      }),
    ).rejects.toMatchObject({ code: "socialPostChangedMeanwhile" })
    const after = await socialPostService.get({
      id: postId,
      workspaceId: fixture.workspaceId,
    })
    expect(after.text).toBe("seller edited this")
    expect(after.media).toEqual([])
  })

  test("the unchanged-since check is made under the post's lock: the write itself refuses after a newer save", async () => {
    const fixture = await makeFixture()
    const postId = await makeDraft(fixture)
    const mine = await makeFile(fixture.workspaceId, "mine.jpg")
    const ai = await makeFile(fixture.workspaceId, "ai.jpg")
    await socialPostService.update({
      id: postId,
      media: [{ mediaLibraryFileId: mine }],
      workspaceId: fixture.workspaceId,
    })

    await expect(
      socialPostService.update({
        id: postId,
        media: [{ mediaLibraryFileId: ai }],
        onlyIfUnchangedSince: new Date(0),
        workspaceId: fixture.workspaceId,
      }),
    ).rejects.toMatchObject({ code: "socialPostChangedMeanwhile" })
    expect(await storedMedia(fixture, postId)).toEqual([mine])
  })

  test("a seller's save that races the attach: one file at the end, and the seller's wins whenever it came second", async () => {
    const fixture = await makeFixture()
    const postId = await makeDraft(fixture)
    const mine = await makeFile(fixture.workspaceId, "mine.jpg")
    const ai = await makeFile(fixture.workspaceId, "ai.jpg")

    const [attached] = await Promise.all([
      attachFinishedMediaToDraft(jobFor(fixture, postId, ai)),
      socialPostService.update({
        id: postId,
        media: [{ mediaLibraryFileId: mine }],
        workspaceId: fixture.workspaceId,
      }),
    ])

    const stored = await storedMedia(fixture, postId)
    expect(stored).toHaveLength(1)
    if (!attached) {
      expect(stored).toEqual([mine])
    }
    // The seller never loses their own choice to the late AI file.
    expect(stored).toEqual([mine])
  })
})
