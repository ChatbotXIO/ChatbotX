import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ generateText: vi.fn() }))

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocks.generateText,
}))

const { PostStudioOutputError, canResearch, researchTopic } = await import(
  "../src/server/post-studio"
)

const model = "model" as never
const source = (url: string, title = "Page") => ({
  id: url,
  sourceType: "url",
  title,
  type: "source",
  url,
})
const answer = (findings: unknown, sources: unknown[]) =>
  mocks.generateText.mockResolvedValueOnce({
    sources,
    text: JSON.stringify({ findings }),
  })
const run = (provider = "openai") =>
  researchTopic({ language: null, model, provider, query: "cà phê muối" })

beforeEach(() => {
  mocks.generateText.mockReset()
})

describe("researchTopic", () => {
  test("runs the provider's own web search and keeps each finding's source ids", async () => {
    answer(
      [
        { sources: ["https://a.vn/x/"], text: "Salted coffee trends." },
        { sources: ["https://b.vn"], text: "Born in Huế." },
      ],
      [source("https://a.vn/x", "A"), source("https://b.vn", "B")],
    )

    const result = await run()

    expect(Object.keys(mocks.generateText.mock.calls[0]?.[0].tools)).toEqual([
      "web_search",
    ])
    expect(result).toEqual({
      findings: [
        { sourceIds: ["s1"], text: "Salted coffee trends." },
        { sourceIds: ["s2"], text: "Born in Huế." },
      ],
      sources: [
        { id: "s1", title: "A", url: "https://a.vn/x" },
        { id: "s2", title: "B", url: "https://b.vn/" },
      ],
    })
  })

  test("a URL the provider did not read is dropped, and a finding left with none goes too", async () => {
    answer(
      [
        { sources: ["https://made-up.example"], text: "Invented." },
        { sources: ["https://a.vn"], text: "Real." },
      ],
      [source("https://a.vn")],
    )

    const result = await run()

    expect(result.findings).toEqual([{ sourceIds: ["s1"], text: "Real." }])
  })

  test("a source that is not http(s) is never kept", async () => {
    answer(
      [
        { sources: ["javascript:alert(1)"], text: "Bad." },
        { sources: ["https://a.vn"], text: "Good." },
      ],
      [source("javascript:alert(1)"), source("https://a.vn")],
    )

    const result = await run()

    expect(result.sources.map((item) => item.url)).toEqual(["https://a.vn/"])
    expect(result.findings).toEqual([{ sourceIds: ["s1"], text: "Good." }])
  })

  test("nothing with a source is a visible failure", async () => {
    answer([{ sources: [], text: "No source." }], [])

    await expect(run()).rejects.toBeInstanceOf(PostStudioOutputError)
  })

  test("a provider without web search is refused before any call", async () => {
    expect(canResearch("deepseek")).toBe(false)
    expect(canResearch("claude")).toBe(true)

    await expect(run("deepseek")).rejects.toBeInstanceOf(PostStudioOutputError)
    expect(mocks.generateText).not.toHaveBeenCalled()
  })

  test("the topic is quoted as material", async () => {
    answer([{ sources: ["https://a.vn"], text: "x" }], [source("https://a.vn")])

    await run()

    expect(mocks.generateText.mock.calls[0]?.[0].prompt).toContain(
      "=====BEGIN TOPIC=====",
    )
  })

  test("a provider failure keeps its kind, so the guard remembers a call that may be charged", async () => {
    mocks.generateText.mockRejectedValue(
      new DOMException("slow", "TimeoutError"),
    )

    await expect(run()).rejects.toMatchObject({
      name: "PostWriterProviderError",
    })
  })
})
