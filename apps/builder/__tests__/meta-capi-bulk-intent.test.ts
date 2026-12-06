// @vitest-environment node

import { createHash } from "node:crypto"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ put: vi.fn(), take: vi.fn() }))

vi.mock("@chatbotx.io/redis", () => ({
  distributedStore: { put: mocks.put, take: mocks.take },
}))

const { bulkConnectIntentStore } = await import(
  "@/features/meta-conversions/lib/bulk-connect-intent"
)
const { BULK_CONNECT_MAX_INTEGRATIONS } = await import(
  "@/features/meta-conversions/lib/capi-connect-result"
)

const intent = {
  workspaceId: "ws-1",
  userId: "user-1",
  channel: "messenger" as const,
  integrationIds: ["101", "102"],
}
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex")

beforeEach(() => {
  vi.clearAllMocks()
})

describe("bulkConnectIntentStore", () => {
  test("keys the intent by the hash of the nonce, for ten minutes, and never stores the raw nonce", async () => {
    await bulkConnectIntentStore.put("raw-nonce", intent)

    const [key, value, ttl] = mocks.put.mock.calls[0] ?? []
    expect(key).toBe(`meta-capi-bulk-intent:${sha256("raw-nonce")}`)
    expect(String(key)).not.toContain("raw-nonce")
    expect(JSON.stringify(value)).not.toContain("raw-nonce")
    expect(ttl).toBe(600)
    expect(value).toEqual({ ...intent, createdAt: expect.any(Number) })
  })

  test("refuses to store more integrations than one batch may hold, or none", async () => {
    const tooMany = Array.from(
      { length: BULK_CONNECT_MAX_INTEGRATIONS + 1 },
      (_, index) => String(index + 1),
    )

    await expect(
      bulkConnectIntentStore.put("n", { ...intent, integrationIds: tooMany }),
    ).rejects.toThrow()
    await expect(
      bulkConnectIntentStore.put("n", { ...intent, integrationIds: [] }),
    ).rejects.toThrow()
    expect(mocks.put).not.toHaveBeenCalled()
  })

  test("takes the intent with an atomic read-and-delete under the same key", async () => {
    mocks.take.mockResolvedValueOnce({ ...intent, createdAt: 1 })

    await expect(bulkConnectIntentStore.take("raw-nonce")).resolves.toEqual({
      ...intent,
      createdAt: 1,
    })

    expect(mocks.take).toHaveBeenCalledWith(
      `meta-capi-bulk-intent:${sha256("raw-nonce")}`,
    )
  })

  test.each([
    ["missing", null],
    ["malformed", { workspaceId: "ws-1" }],
    ["another channel", { ...intent, channel: "whatsapp", createdAt: 1 }],
  ])("reads a %s intent as nothing", async (_name, stored) => {
    mocks.take.mockResolvedValueOnce(stored)

    await expect(bulkConnectIntentStore.take("n")).resolves.toBeNull()
  })
})
