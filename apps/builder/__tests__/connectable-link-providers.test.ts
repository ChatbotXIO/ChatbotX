// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  resolveChannelPolicy: vi.fn(),
  hasOAuthCredential: vi.fn(),
}))

vi.mock("server-only", () => ({}))
vi.mock("@/lib/workspace/resolve-visible-channels", () => ({
  resolveChannelPolicy: mocks.resolveChannelPolicy,
}))
vi.mock("@/features/connections/lib/resolve-connect-credential", () => ({
  hasOAuthCredential: mocks.hasOAuthCredential,
}))
vi.mock("@/features/connections/lib/assert-generic-provider-allowed", () => ({
  assertGenericProviderAllowed: vi.fn(),
}))
vi.mock("@/features/connections/lib/connect-flow", () => ({
  assertChannelCreatable: vi.fn(),
}))

const { resolveConnectableLinkProviders } = await import(
  "../src/features/connect-links/lib/connectable-link-providers"
)

const { toChannelType } = await import("@chatbotx.io/connections")

const ALL_CHANNELS = [
  "instagram",
  "instagramFacebook",
  "tiktok",
  "messenger",
  "threads",
  "zalo",
].map((provider) => toChannelType(provider as "instagram"))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveChannelPolicy.mockResolvedValue({
    ownerId: "owner-1",
    visibleChannels: ALL_CHANNELS,
  })
})

describe("resolveConnectableLinkProviders", () => {
  test("offers only the channels whose platform credential is configured", async () => {
    mocks.hasOAuthCredential.mockImplementation(
      async ({ provider }: { provider: string }) =>
        ["messenger", "instagram"].includes(provider),
    )

    await expect(resolveConnectableLinkProviders("ws-1")).resolves.toEqual([
      "instagram",
      "messenger",
    ])
  })

  test("asks for each candidate's credential once, with the policy's tenant-aware owner", async () => {
    mocks.hasOAuthCredential.mockResolvedValue(true)

    const providers = await resolveConnectableLinkProviders("ws-1")

    expect(mocks.resolveChannelPolicy).toHaveBeenCalledTimes(1)
    expect(mocks.hasOAuthCredential).toHaveBeenCalledTimes(providers.length)
    expect(mocks.hasOAuthCredential).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: "owner-1" }),
    )
  })

  test("a channel hidden for the tenant is not offered even with a credential", async () => {
    mocks.resolveChannelPolicy.mockResolvedValue({
      ownerId: "owner-1",
      visibleChannels: [toChannelType("tiktok")],
    })
    mocks.hasOAuthCredential.mockResolvedValue(true)

    await expect(resolveConnectableLinkProviders("ws-1")).resolves.toEqual([
      "tiktok",
    ])
    expect(mocks.hasOAuthCredential).toHaveBeenCalledTimes(1)
  })

  test("a failed credential lookup is an error, not a missing channel", async () => {
    mocks.hasOAuthCredential.mockRejectedValue(new Error("db down"))

    await expect(resolveConnectableLinkProviders("ws-1")).rejects.toThrow(
      "db down",
    )
  })

  test("no channel is offered when nothing is configured or the workspace is gone", async () => {
    mocks.hasOAuthCredential.mockResolvedValue(false)
    await expect(resolveConnectableLinkProviders("ws-1")).resolves.toEqual([])

    mocks.resolveChannelPolicy.mockResolvedValue(false)
    await expect(resolveConnectableLinkProviders("ws-1")).resolves.toEqual([])
  })
})
