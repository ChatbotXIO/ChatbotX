import { beforeEach, describe, expect, test, vi } from "vitest"

const fetchFacebookPostAuthorPictureUrl = vi.hoisted(() => vi.fn())

vi.mock("@chatbotx.io/integration-messenger/apis/post-author-picture", () => ({
  fetchFacebookPostAuthorPictureUrl,
}))

const { createPostAuthorAvatarOps } = await import(
  "../src/post-author-avatar-ops"
)

describe("createPostAuthorAvatarOps", () => {
  beforeEach(() => fetchFacebookPostAuthorPictureUrl.mockReset())

  test("reads a Facebook creator's picture with the inbox token", async () => {
    fetchFacebookPostAuthorPictureUrl.mockResolvedValue("https://cdn/u.jpg")

    await expect(
      createPostAuthorAvatarOps().fetchPictureUrl({
        accessToken: "TOKEN",
        authorExternalId: "u-1",
        publisherKey: "facebook",
      }),
    ).resolves.toBe("https://cdn/u.jpg")
    expect(fetchFacebookPostAuthorPictureUrl).toHaveBeenCalledWith({
      accessToken: "TOKEN",
      authorId: "u-1",
    })
  })

  test("a network that reports no creators has no creator pictures", async () => {
    await expect(
      createPostAuthorAvatarOps().fetchPictureUrl({
        accessToken: "TOKEN",
        authorExternalId: "u-1",
        publisherKey: "threads",
      }),
    ).resolves.toBeNull()
    expect(fetchFacebookPostAuthorPictureUrl).not.toHaveBeenCalled()
  })
})
