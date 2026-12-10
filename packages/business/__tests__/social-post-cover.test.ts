import { beforeEach, describe, expect, test, vi } from "vitest"

const findById = vi.fn()
vi.mock("../src/media-library-file/service", () => ({
  mediaLibraryFileService: { findById: (input: unknown) => findById(input) },
}))

const { resolveCoverImage } = await import("../src/social-post/cover")

const file = (overrides: Record<string, unknown> = {}) => ({
  mimeType: "image/jpeg",
  path: "ws/cover.jpg",
  size: 1000,
  status: "ready",
  ...overrides,
})

const resolve = (
  provider: "facebook" | "instagram" | "tiktok",
  contentType: "reel" | "video",
  id = "file1",
) =>
  resolveCoverImage({
    contentType,
    options: { coverMediaFileId: id },
    provider,
    workspaceId: "w1",
  })

beforeEach(() => {
  findById.mockReset()
})

describe("resolveCoverImage", () => {
  test("returns the file path of a usable Instagram reel cover, scoped to the workspace", async () => {
    findById.mockResolvedValue(file())
    await expect(resolve("instagram", "reel")).resolves.toEqual({
      path: "ws/cover.jpg",
    })
    expect(findById).toHaveBeenCalledWith({ id: "file1", workspaceId: "w1" })
  })

  test("nothing is looked up for no cover or a network without one", async () => {
    await expect(resolve("instagram", "reel", "")).resolves.toEqual({})
    await expect(resolve("tiktok", "video")).resolves.toEqual({})
    expect(findById).not.toHaveBeenCalled()
  })

  test.each([
    ["a missing file", null],
    ["a file still processing", file({ status: "processing" })],
    ["a PNG on Instagram", file({ mimeType: "image/png" })],
    ["a file over 8 MB", file({ size: 9 * 1024 * 1024 })],
  ])("%s is a coverImageInvalid issue", async (_name, row) => {
    findById.mockResolvedValue(row)
    const result = await resolve("instagram", "reel")
    expect(result.issue?.code).toBe("coverImageInvalid")
    expect(result.path).toBeUndefined()
  })

  test("Facebook accepts a PNG", async () => {
    findById.mockResolvedValue(file({ mimeType: "image/png" }))
    await expect(resolve("facebook", "video")).resolves.toEqual({
      path: "ws/cover.jpg",
    })
  })
})
