import { describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ generate: vi.fn() }))

vi.mock(
  "@chatbotx.io/business/social-post-ai/service",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@chatbotx.io/business/social-post-ai/service")
    >()),
    socialPostAiService: {
      generate: mocks.generate,
      textTargetsForDestinations: async () => ({
        limits: [
          { limit: 63_206, provider: "facebook" },
          { limit: 500, provider: "threads" },
        ],
        providers: ["facebook", "threads"],
      }),
    },
  }),
)

const { writeFeedPost } = await import(
  "../src/server/services/feed-post-writer"
)

const input = {
  actorId: "feed-1",
  brief: "Hello",
  destinationIds: ["d1", "d2"],
  idempotencyKey: "k",
  instructions: null,
  integrationId: null,
  item: { link: null, summary: null, title: "Hello" },
  model: null,
  workspaceId: "w",
}

describe("writeFeedPost for one network", () => {
  test("writes in that network's style and limit only, keyed by network", async () => {
    mocks.generate.mockResolvedValue({ text: "AI threads" })

    await writeFeedPost({ ...input, provider: "threads" })

    const props = mocks.generate.mock.calls[0]?.[0]
    expect(props.limits).toEqual([{ limit: 500, provider: "threads" }])
    expect(props.request).toMatchObject({
      limit: 500,
      provider: "threads",
      providers: ["threads"],
    })
  })

  test("without a network it writes one text for all, keeping the old request", async () => {
    mocks.generate.mockResolvedValue({ text: "AI shared" })

    await writeFeedPost({ ...input, provider: null })

    const props = mocks.generate.mock.calls.at(-1)?.[0]
    expect(props.request.providers).toEqual(["facebook", "threads"])
    expect(props.request).not.toHaveProperty("provider")
  })
})
