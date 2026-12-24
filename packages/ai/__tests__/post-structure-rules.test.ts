import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ generateText: vi.fn() }))
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocks.generateText,
}))

const { BODY_RULE, HOOK_RULE, copiedSentences } = await import(
  "../src/server/services/post-studio/prompt-blocks"
)
const { buildPostWriterPrompt } = await import(
  "../src/server/services/post-writer"
)
const { draftFromIdea, generatePost, suggestOpenings, writeSeriesRun } =
  await import("../src/server/post-studio")
const { postStudioBriefs } = await import("./fixtures/post-studio-briefs")

const LINE_BREAKS = /line break between/
const NEXT_STEP = /next step/
const profile = postStudioBriefs[0]?.profile as never
const model = "model" as never
const lastPrompt = (): string =>
  mocks.generateText.mock.calls.at(-1)?.[0].prompt ?? ""
const answer = (value: unknown) =>
  mocks.generateText.mockResolvedValueOnce({ text: JSON.stringify(value) })
const variants = { variants: [{ provider: "facebook", text: "Hi. Body." }] }
const idea = {
  brief: "b",
  channelPostId: null,
  claims: [],
  id: "i",
  needsInput: null,
  productId: null,
  source: "pageFit" as const,
  title: "t",
}
const networks = {
  providerLimits: [{ limit: 2200, provider: "facebook" as const }],
  providers: ["facebook" as const],
}
const writer = {
  brief: "Mugs are back",
  callToAction: false,
  callToActionText: null,
  emoji: false,
  hashtags: false,
  languageName: null,
  limit: null,
  perNetwork: false,
  providerLimits: [],
  providers: ["facebook" as const],
  text: "Mugs are back in stock.",
  tone: null,
  variants: 1,
}

beforeEach(() => mocks.generateText.mockReset())

describe("every post is written as a hook, then a body", () => {
  test.each(["write", "rewrite"] as const)("the writer's %s mode", (mode) => {
    const { prompt } = buildPostWriterPrompt({ ...writer, mode })
    expect(prompt).toContain(HOOK_RULE)
    expect(prompt).toContain(BODY_RULE)
  })

  test("a draft, a post from a sentence and a series run", async () => {
    answer({ claimsUsed: [], ...variants })
    await draftFromIdea({ idea, model, profile, ...networks })
    expect(lastPrompt()).toContain(HOOK_RULE)
    expect(lastPrompt()).toContain(BODY_RULE)

    answer({
      claimsUsed: [],
      productId: null,
      requestedTime: null,
      ...variants,
    })
    await generatePost({
      model,
      now: new Date("2026-12-01T00:00:00Z"),
      products: [],
      profile,
      prompt: "mugs are back",
      timezone: "UTC",
      ...networks,
    })
    expect(lastPrompt()).toContain(HOOK_RULE)
    expect(lastPrompt()).toContain(BODY_RULE)

    answer({ angle: "a", claimsUsed: [], productId: null, ...variants })
    await writeSeriesRun({
      memory: { angles: [], openings: [], productIds: [] },
      model,
      products: [],
      profile,
      topic: "mugs",
      ...networks,
    } as never)
    expect(lastPrompt()).toContain(HOOK_RULE)
    expect(lastPrompt()).toContain(BODY_RULE)
  })

  test("the body puts a line break between its ideas", () => {
    expect(BODY_RULE).toMatch(LINE_BREAKS)
  })

  test("the body asks no call to action of its own: that is the call-to-action option's job", () => {
    expect(BODY_RULE).not.toMatch(NEXT_STEP)
  })

  test("a thread takes the hook rule only: its pieces have their own shape", async () => {
    answer({
      claimsUsed: [],
      productId: null,
      requestedTime: null,
      thread: ["A.", "B.", "C."],
    })
    await generatePost({
      format: "thread",
      model,
      now: new Date("2026-12-01T00:00:00Z"),
      products: [],
      profile,
      prompt: "mugs are back",
      threadPieces: 3,
      timezone: "UTC",
      ...networks,
    })
    expect(lastPrompt()).toContain(HOOK_RULE)
    expect(lastPrompt()).not.toContain(BODY_RULE)
  })

  test("openings are hooks only", async () => {
    answer({ openings: ["a", "b", "c"] })
    await suggestOpenings({ idea, model, profile })
    expect(lastPrompt()).toContain(HOOK_RULE)
    expect(lastPrompt()).not.toContain(BODY_RULE)
  })
})

describe("copiedSentences works in any language", () => {
  test("a language written without spaces", () => {
    const source =
      "新しいマグカップが入荷しました。今日から店頭で販売しています。"
    expect(
      copiedSentences(
        "新しいマグカップが入荷しました。ぜひ見に来てください。",
        source,
      ),
    ).toEqual(["新しいマグカップが入荷しました。"])
  })

  test("a sentence with a word or two changed still counts as copied", () => {
    const source =
      "Bạn có thể tạo luồng chatbot bằng thao tác kéo thả, dùng tài liệu hoặc website làm nguồn kiến thức cho AI Agent."
    expect(
      copiedSentences(
        "Bạn có thể kéo thả để tạo luồng chatbot, dùng tài liệu hoặc website làm nguồn kiến thức cho AI Agent.",
        source,
      ),
    ).toEqual([source])
  })

  test("the same facts in new words do not count", () => {
    expect(
      copiedSentences(
        "Drag and drop a chatbot flow, and let the AI Agent learn from your docs.",
        "You can create chatbot flows with drag and drop, using documents or a website as the AI Agent's knowledge.",
      ),
    ).toEqual([])
  })

  test("a sentence split over two lines still counts as copied", () => {
    const source =
      "You can create chatbot flows with drag and drop and let your staff take over when needed."
    expect(
      copiedSentences(
        "Big news!\nYou can create chatbot flows with drag and drop\nand let your staff take over when needed.",
        source,
      ),
    ).toEqual([source])
  })

  test("the same words in another order are new wording", () => {
    expect(
      copiedSentences(
        "Hot coffee fills our red mugs.",
        "Our red mugs hold hot coffee.",
      ),
    ).toEqual([])
  })

  test("a short common sentence does not count", () => {
    expect(copiedSentences("Thanks! New mugs.", "Thanks! Old cups.")).toEqual(
      [],
    )
  })
})
