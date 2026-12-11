// @vitest-environment node

/**
 * Media normalization against a real Postgres: the conditional update that
 * decides who settles a `processing` file, the rewrite of the post copies in
 * the same transaction, the retry of a failed file and the hourly sweep.
 *
 * Needs the approved migrations (`media_library_file_normalize`,
 * `media_library_file_processing_index`). Commits for real, so every test
 * deletes its workspace afterwards.
 */

import { db, eq } from "@chatbotx.io/database/client"
import {
  mediaLibraryFileRepository,
  mediaLibraryFolderRepository,
  socialPostRepository,
} from "@chatbotx.io/database/repositories"
import {
  inboxModel,
  mediaLibraryFileModel,
  publishDestinationModel,
  socialPostMediaModel,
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

const enqueue = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const emitted = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: (_key: string, fn: () => Promise<unknown>) => fn(),
  invalidateCacheByTags: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  enqueueMediaNormalize: enqueue,
}))
vi.mock("../../src/platform/settings", () => ({
  resolveTenantSettings: async () => ({ storageUrl: "https://files.test" }),
}))
vi.mock("../../src/social-post/notify", () => ({
  emitSocialPostChanged: vi.fn().mockResolvedValue(undefined),
}))
vi.mock("../../src/media-library/notify", () => ({
  emitMediaLibraryFileChanged: emitted,
}))

const { mediaLibraryService } = await import("../../src/media-library/service")
const { socialPostService } = await import("../../src/social-post/service")

const databaseUrl = realDatabaseUrl()

type Fixture = { destinationId: string; userId: string; workspaceId: string }

describe.skipIf(!databaseUrl)("media normalization", () => {
  const created: Fixture[] = []

  const makeFixture = async (): Promise<Fixture> => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `norm-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `norm-${suffix}`, ownerId: user.id })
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
    vi.clearAllMocks()
    for (const { workspaceId, userId } of created.splice(0)) {
      await db
        .delete(socialPostTargetModel)
        .where(eq(socialPostTargetModel.workspaceId, workspaceId))
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const upload = (fixture: Fixture, mimeType = "video/quicktime") =>
    mediaLibraryService.createFile({
      mimeType,
      name: "clip.mov",
      path: `public/space/${fixture.workspaceId}/media-library/${createId()}`,
      size: 5000,
      workspaceId: fixture.workspaceId,
    })

  const readFile = async (id: string) =>
    (
      await db
        .select()
        .from(mediaLibraryFileModel)
        .where(eq(mediaLibraryFileModel.id, id))
    )[0]

  test("an uploaded video starts processing and is queued; a PDF is ready at once", async () => {
    const fixture = await makeFixture()

    const video = await upload(fixture)
    const pdf = await upload(fixture, "application/pdf")

    expect(video.status).toBe("processing")
    expect(pdf.status).toBe("ready")
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(enqueue).toHaveBeenCalledWith({
      fileId: video.id,
      kind: "video",
      workspaceId: fixture.workspaceId,
    })
  })

  test("ready with a new object swaps the path, keeps the original and rewrites the post copies in one go", async () => {
    const fixture = await makeFixture()
    const file = await upload(fixture, "image/png")
    const post = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      media: [{ mediaLibraryFileId: file.id }],
      targets: [{ destinationId: fixture.destinationId, options: {} }],
      text: "hello",
      workspaceId: fixture.workspaceId,
    })

    const settled = await mediaLibraryService.settleNormalization({
      fileId: file.id,
      result: {
        durationMs: null,
        height: 900,
        kind: "ready",
        replacement: {
          mimeType: "image/jpeg",
          originalPath: file.path,
          path: "public/space/x/media-library/new",
          size: 123,
        },
        width: 1440,
      },
      workspaceId: fixture.workspaceId,
    })

    expect(settled).toBe(true)
    const row = await readFile(file.id)
    expect(row).toMatchObject({
      height: 900,
      mimeType: "image/jpeg",
      originalPath: file.path,
      path: "public/space/x/media-library/new",
      size: 123,
      status: "ready",
      width: 1440,
    })
    const [copy] = await socialPostRepository.listPostMedia({
      postIds: [post.id],
      workspaceId: fixture.workspaceId,
    })
    expect(copy).toMatchObject({
      fileStatus: "ready",
      mimeType: "image/jpeg",
      path: "public/space/x/media-library/new",
      size: 123,
      width: 1440,
    })
    expect(emitted).toHaveBeenCalledWith({
      fileId: file.id,
      status: "ready",
      workspaceId: fixture.workspaceId,
    })
  })

  test("a post that kept the original path still reads the file's current object", async () => {
    const fixture = await makeFixture()
    const file = await upload(fixture, "image/png")
    const post = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      media: [{ mediaLibraryFileId: file.id }],
      targets: [{ destinationId: fixture.destinationId, options: {} }],
      text: "hello",
      workspaceId: fixture.workspaceId,
    })
    await mediaLibraryService.settleNormalization({
      fileId: file.id,
      result: {
        durationMs: null,
        height: 900,
        kind: "ready",
        replacement: {
          mimeType: "image/jpeg",
          originalPath: file.path,
          path: "public/space/x/media-library/new",
          size: 123,
        },
        width: 1440,
      },
      workspaceId: fixture.workspaceId,
    })
    // The post copied the original path before the settle and inserted it after.
    await db
      .update(socialPostMediaModel)
      .set({ mimeType: "image/png", path: file.path, size: 5000 })
      .where(eq(socialPostMediaModel.workspaceId, fixture.workspaceId))

    const [media] = await socialPostRepository.listPostMedia({
      postIds: [post.id],
      workspaceId: fixture.workspaceId,
    })

    expect(media).toMatchObject({
      mimeType: "image/jpeg",
      path: "public/space/x/media-library/new",
      size: 123,
    })
  })

  test("a skipped file writes its probed metadata to the row and to the post copies", async () => {
    const fixture = await makeFixture()
    const file = await upload(fixture)
    const post = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      media: [{ mediaLibraryFileId: file.id }],
      targets: [{ destinationId: fixture.destinationId, options: {} }],
      text: "hello",
      workspaceId: fixture.workspaceId,
    })

    await mediaLibraryService.settleNormalization({
      fileId: file.id,
      result: { durationMs: 4000, height: 1920, kind: "ready", width: 1080 },
      workspaceId: fixture.workspaceId,
    })

    expect(await readFile(file.id)).toMatchObject({
      durationMs: 4000,
      height: 1920,
      path: file.path,
      width: 1080,
    })
    const [copy] = await db
      .select()
      .from(socialPostMediaModel)
      .where(eq(socialPostMediaModel.socialPostId, post.id))
    expect(copy).toMatchObject({
      durationMs: 4000,
      height: 1920,
      path: file.path,
      width: 1080,
    })
  })

  test("deleting returns the paths the row held when it was deleted", async () => {
    const fixture = await makeFixture()
    const file = await upload(fixture)
    await mediaLibraryService.settleNormalization({
      fileId: file.id,
      result: {
        durationMs: 1,
        height: 1,
        kind: "ready",
        replacement: {
          mimeType: "video/mp4",
          originalPath: file.path,
          path: "public/space/x/media-library/new",
          size: 1,
        },
        width: 1,
      },
      workspaceId: fixture.workspaceId,
    })

    const deleted = await mediaLibraryFileRepository.deleteById({
      id: file.id,
      workspaceId: fixture.workspaceId,
    })

    expect(deleted).toEqual({
      originalPath: file.path,
      path: "public/space/x/media-library/new",
    })
    expect(
      await mediaLibraryFileRepository.deleteById({
        id: file.id,
        workspaceId: fixture.workspaceId,
      }),
    ).toBeNull()
  })

  test("deleting a folder's files returns the current paths, including a replaced object", async () => {
    const fixture = await makeFixture()
    const file = await upload(fixture)
    const folder = await mediaLibraryFolderRepository.create({
      name: "f",
      workspaceId: fixture.workspaceId,
    })
    await mediaLibraryFileRepository.moveToFolder({
      fileIds: [file.id],
      folderId: folder.id,
      workspaceId: fixture.workspaceId,
    })
    await mediaLibraryService.settleNormalization({
      fileId: file.id,
      result: {
        durationMs: 1,
        height: 1,
        kind: "ready",
        replacement: {
          mimeType: "video/mp4",
          originalPath: file.path,
          path: "public/space/x/media-library/new",
          size: 1,
        },
        width: 1,
      },
      workspaceId: fixture.workspaceId,
    })

    const deleted = await mediaLibraryFileRepository.deleteByFolder({
      folderId: folder.id,
      workspaceId: fixture.workspaceId,
    })

    expect(deleted).toEqual([
      { originalPath: file.path, path: "public/space/x/media-library/new" },
    ])
  })

  test("only one of two racing workers settles a file; the other is told to drop its object", async () => {
    const fixture = await makeFixture()
    const file = await upload(fixture)
    const result = {
      durationMs: 1000,
      height: 10,
      kind: "ready" as const,
      width: 10,
    }

    const first = await mediaLibraryService.settleNormalization({
      fileId: file.id,
      result,
      workspaceId: fixture.workspaceId,
    })
    const second = await mediaLibraryService.settleNormalization({
      fileId: file.id,
      result: { kind: "failed", reason: "processingFailed" },
      workspaceId: fixture.workspaceId,
    })

    expect([first, second]).toEqual([true, false])
    expect((await readFile(file.id))?.status).toBe("ready")
  })

  test("a deleted file settles nothing", async () => {
    const fixture = await makeFixture()
    const file = await upload(fixture)
    await mediaLibraryFileRepository.deleteById({
      id: file.id,
      workspaceId: fixture.workspaceId,
    })

    expect(
      await mediaLibraryService.settleNormalization({
        fileId: file.id,
        result: { kind: "failed", reason: "unreadable" },
        workspaceId: fixture.workspaceId,
      }),
    ).toBe(false)
  })

  test("a failed file is retried only for a reason another try can fix", async () => {
    const fixture = await makeFixture()
    const hopeless = await upload(fixture)
    const timedOut = await upload(fixture)
    for (const [file, reason] of [
      [hopeless, "unreadable"],
      [timedOut, "timeout"],
    ] as const) {
      await mediaLibraryService.settleNormalization({
        fileId: file.id,
        result: { kind: "failed", reason },
        workspaceId: fixture.workspaceId,
      })
    }
    enqueue.mockClear()

    await expect(
      mediaLibraryService.retryProcessing({
        fileId: hopeless.id,
        workspaceId: fixture.workspaceId,
      }),
    ).rejects.toMatchObject({ code: "mediaNotRetryable" })
    const retried = await mediaLibraryService.retryProcessing({
      fileId: timedOut.id,
      workspaceId: fixture.workspaceId,
    })

    expect(retried.status).toBe("processing")
    expect(retried.statusReason).toBeNull()
    expect(enqueue).toHaveBeenCalledTimes(1)
  })

  test("the hourly sweep enqueues only files stuck for over an hour", async () => {
    const fixture = await makeFixture()
    const stuck = await upload(fixture)
    const fresh = await upload(fixture)
    await db
      .update(mediaLibraryFileModel)
      .set({ updatedAt: new Date(Date.now() - 2 * 3_600_000) })
      .where(eq(mediaLibraryFileModel.id, stuck.id))
    enqueue.mockClear()

    await mediaLibraryService.requeueStuckProcessing()

    const queued = enqueue.mock.calls.map((call) => call[0].fileId)
    expect(queued).toContain(stuck.id)
    expect(queued).not.toContain(fresh.id)
  })

  test("a swept file goes to the back, so files a worker skips cannot fill every sweep", async () => {
    const fixture = await makeFixture()
    const stuck = await upload(fixture)
    await db
      .update(mediaLibraryFileModel)
      .set({ updatedAt: new Date(Date.now() - 2 * 3_600_000) })
      .where(eq(mediaLibraryFileModel.id, stuck.id))

    await mediaLibraryService.requeueStuckProcessing()
    enqueue.mockClear()
    await mediaLibraryService.requeueStuckProcessing()

    expect(enqueue.mock.calls.map((call) => call[0].fileId)).not.toContain(
      stuck.id,
    )
  })
})
