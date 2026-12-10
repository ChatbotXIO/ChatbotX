// @vitest-environment node

/**
 * The AI label travels with the library file: the media query the publisher
 * already runs returns it, however the file got onto the post (attached, removed,
 * picked again). A file the seller uploaded is never AI. Needs a real Postgres.
 */

import { db, eq } from "@chatbotx.io/database/client"
import { socialPostRepository } from "@chatbotx.io/database/repositories"
import {
  inboxModel,
  mediaLibraryFileModel,
  publishDestinationModel,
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

describe.skipIf(!realDatabaseUrl())("AI label travels with the file", () => {
  const created: { userId: string; workspaceId: string }[] = []

  afterEach(async () => {
    for (const { workspaceId, userId } of created.splice(0)) {
      await db.delete(workspaceModel).where(eq(workspaceModel.id, workspaceId))
      await db.delete(userModel).where(eq(userModel.id, userId))
    }
  })

  const makeWorkspace = async () => {
    const suffix = `${Date.now()}-${Math.random()}`
    const [user] = await db
      .insert(userModel)
      .values({ email: `ai-label-${suffix}@example.test` })
      .returning({ id: userModel.id })
    const [workspace] = await db
      .insert(workspaceModel)
      .values({ name: `ai-label-${suffix}`, ownerId: user.id })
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
    created.push({ userId: user.id, workspaceId: workspace.id })
    return { destinationId: binding.id, workspaceId: workspace.id }
  }

  const makeFile = async (workspaceId: string, aiGenerated: boolean) => {
    const [file] = await db
      .insert(mediaLibraryFileModel)
      .values({
        aiGenerated,
        mimeType: "image/jpeg",
        name: "a.jpg",
        path: `label/${createId()}/a.jpg`,
        size: 10,
        workspaceId,
      })
      .returning({ id: mediaLibraryFileModel.id })
    return file.id
  }

  const labelsOf = async (postId: string, workspaceId: string) =>
    (
      await socialPostRepository.listPostMedia({
        postIds: [postId],
        workspaceId,
      })
    ).map((row) => row.aiGenerated)

  test("a target with its own media reads the label from the same kind of query", async () => {
    const { destinationId, workspaceId } = await makeWorkspace()
    const ai = await makeFile(workspaceId, true)
    const upload = await makeFile(workspaceId, false)
    const post = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [
        {
          destinationId,
          media: [{ mediaLibraryFileId: ai }, { mediaLibraryFileId: upload }],
          options: {},
        },
      ],
      text: "hello",
      workspaceId,
    })

    const [target] = await socialPostRepository.listTargets({
      postIds: [post.id],
      workspaceId,
    })
    const rows = await socialPostRepository.listTargetMedia({
      targetIds: [target.id],
      workspaceId,
    })

    expect(rows.map((row) => row.aiGenerated)).toEqual([true, false])
  })

  test("the post as the app reads it carries the label on its shared and its own files", async () => {
    const { destinationId, workspaceId } = await makeWorkspace()
    const ai = await makeFile(workspaceId, true)
    const upload = await makeFile(workspaceId, false)
    const post = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      media: [{ mediaLibraryFileId: upload }],
      targets: [
        { destinationId, media: [{ mediaLibraryFileId: ai }], options: {} },
      ],
      text: "hello",
      workspaceId,
    })

    const read = await socialPostService.get({ id: post.id, workspaceId })

    expect(read.media.map((file) => file.aiGenerated)).toEqual([false])
    expect(read.targets[0]?.media.map((file) => file.aiGenerated)).toEqual([
      true,
    ])
  })

  test("an AI file keeps its label after it was removed and picked again; an upload stays false", async () => {
    const { destinationId, workspaceId } = await makeWorkspace()
    const ai = await makeFile(workspaceId, true)
    const upload = await makeFile(workspaceId, false)
    const post = await socialPostService.create({
      createdById: null,
      createdVia: "api",
      targets: [{ destinationId, options: {} }],
      text: "hello",
      workspaceId,
    })

    await socialPostService.update({
      id: post.id,
      media: [{ mediaLibraryFileId: ai }],
      workspaceId,
    })
    expect(await labelsOf(post.id, workspaceId)).toEqual([true])

    await socialPostService.update({ id: post.id, media: [], workspaceId })
    expect(await labelsOf(post.id, workspaceId)).toEqual([])

    await socialPostService.update({
      id: post.id,
      media: [{ mediaLibraryFileId: ai }],
      workspaceId,
    })
    expect(await labelsOf(post.id, workspaceId)).toEqual([true])

    await socialPostService.update({
      id: post.id,
      media: [{ mediaLibraryFileId: upload }],
      workspaceId,
    })
    expect(await labelsOf(post.id, workspaceId)).toEqual([false])
  })
})
