// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockWithCache } = vi.hoisted(() => ({ mockWithCache: vi.fn() }))

vi.mock("@chatbotx.io/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/redis")>()),
  withCache: mockWithCache,
}))

const { conversationService } = await import("../src/conversation/service")

describe("conversationService.findAnyNonReviewByContact", () => {
  const findFirst = vi.fn()
  const tx = { query: { conversationModel: { findFirst } } }

  beforeEach(() => {
    vi.clearAllMocks()
    mockWithCache.mockImplementation(async (_key, fn) => await fn())
  })

  test("is cached under its own key, never the key of findBy({ contactId, workspaceId })", async () => {
    findFirst.mockResolvedValue({ id: "conv-1" })

    await conversationService.findAnyNonReviewByContact({
      contactId: "contact-1",
      workspaceId: "ws-1",
      tx: tx as never,
    })

    const [key, , options] = mockWithCache.mock.calls[0]
    expect(key).not.toBe(
      `conversations:${JSON.stringify({ contactId: "contact-1", workspaceId: "ws-1" })}`,
    )
    expect(key).toContain("contact-1")
    expect(key).toContain("ws-1")
    expect(options.dynamicTags({ id: "conv-1" })).toEqual([
      "conversations:conv-1",
    ])
  })
})
