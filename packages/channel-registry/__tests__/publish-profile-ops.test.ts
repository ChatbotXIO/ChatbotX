import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  facebook: vi.fn(),
  instagram: vi.fn(),
  instagramFacebook: vi.fn(),
}))

vi.mock("@chatbotx.io/integration-messenger/apis/page-profile", () => ({
  getFacebookPageProfile: mocks.facebook,
}))
vi.mock("@chatbotx.io/integration-instagram/apis/profile", () => ({
  getInstagramProfile: mocks.instagram,
}))
vi.mock("@chatbotx.io/integration-instagram-facebook/apis/profile", () => ({
  getInstagramFacebookProfile: mocks.instagramFacebook,
}))

const { createPublishProfileOps } = await import("../src/publish-profile-ops")

beforeEach(() => {
  vi.clearAllMocks()
})

describe("createPublishProfileOps", () => {
  test("a Facebook Page is read by page id", async () => {
    mocks.facebook.mockResolvedValue({ status: "noPermission" })

    const result = await createPublishProfileOps().read({
      accessToken: "t",
      externalId: "page-1",
      publisherKey: "facebook",
    })

    expect(result).toEqual({ status: "noPermission" })
    expect(mocks.facebook).toHaveBeenCalledWith({
      accessToken: "t",
      pageId: "page-1",
    })
  })

  test("Instagram Login reads /me; Facebook Login reads by IG id", async () => {
    mocks.instagram.mockResolvedValue({ status: "noPermission" })
    mocks.instagramFacebook.mockResolvedValue({ status: "noPermission" })
    const ops = createPublishProfileOps()

    await ops.read({
      accessToken: "a",
      externalId: "x",
      publisherKey: "instagram",
    })
    await ops.read({
      accessToken: "b",
      externalId: "ig-9",
      publisherKey: "instagramFacebook",
    })

    expect(mocks.instagram).toHaveBeenCalledWith({ accessToken: "a" })
    expect(mocks.instagramFacebook).toHaveBeenCalledWith({
      accessToken: "b",
      igId: "ig-9",
    })
  })

  test.each([
    "threads",
    "tiktok",
  ] as const)("%s has no reader: unsupported, no call", async (publisherKey) => {
    const result = await createPublishProfileOps().read({
      accessToken: "t",
      externalId: "x",
      publisherKey,
    })

    expect(result).toEqual({ status: "unsupported" })
    expect(mocks.facebook).not.toHaveBeenCalled()
  })
})
