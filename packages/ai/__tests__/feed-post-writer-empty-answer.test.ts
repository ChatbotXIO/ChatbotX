import { createOpenAI } from "@ai-sdk/openai"
import { PostAiProviderFailure } from "@chatbotx.io/business/social-post-ai/service"
import { describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ model: undefined as unknown }))

vi.mock(
  "@chatbotx.io/business/social-post-ai/service",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@chatbotx.io/business/social-post-ai/service")
    >()),
    socialPostAiService: {
      generate: async (props: {
        produce: (resolved: { model: unknown }) => Promise<unknown>
      }) => props.produce({ model: mocks.model }),
      textTargetsForDestinations: async () => ({
        limits: [{ limit: 280, provider: "threads" }],
        providers: ["threads"],
      }),
    },
  }),
)

const { writeFeedPost } = await import(
  "../src/server/services/feed-post-writer"
)

const emptyReasoning = {
  created_at: 1,
  id: "resp_1",
  model: "gpt-5.4-mini",
  object: "response",
  output: [{ id: "rs_1", summary: [], type: "reasoning" }],
  status: "completed",
  usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
}

describe("writeFeedPost", () => {
  test("an empty answer reaches the post guard as emptyOutput, keeping its cause", async () => {
    mocks.model = createOpenAI({
      apiKey: "test",
      fetch: (() => Response.json(emptyReasoning)) as unknown as typeof fetch,
    }).responses("gpt-5.4-mini")

    const error = await writeFeedPost({
      actorId: "a",
      brief: null,
      destinationIds: ["d1"],
      idempotencyKey: "k",
      instructions: null,
      item: { link: null, summary: "s", title: "t" },
      workspaceId: "w",
    } as never).then(
      () => null,
      (caught: unknown) => caught,
    )

    expect(error).toBeInstanceOf(PostAiProviderFailure)
    expect((error as PostAiProviderFailure).code).toBe("emptyOutput")
    expect((error as PostAiProviderFailure).cause).toBeInstanceOf(Error)
  })
})
