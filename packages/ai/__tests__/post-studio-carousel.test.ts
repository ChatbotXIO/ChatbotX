import { beforeEach, describe, expect, test, vi } from "vitest"
import { postStudioBriefs } from "./fixtures/post-studio-briefs"

const mocks = vi.hoisted(() => ({ generateText: vi.fn() }))

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocks.generateText,
}))

const { PostStudioOutputError, suggestCarousel } = await import(
  "../src/server/post-studio"
)

const model = "model" as never
const profile = postStudioBriefs[0].profile

type Answer = {
  kind?: string | null
  reason?: string | null
  slides: { headline: string; body?: string | null }[]
}
const slides = (count: number, headline = "Tiêu đề") =>
  Array.from({ length: count }, (_, index) => ({
    body: null,
    headline: `${headline} ${index + 1}`,
  }))
const answer = (value: Answer) =>
  mocks.generateText.mockResolvedValueOnce({
    text: JSON.stringify({
      kind: "sales",
      reason: "Bài bán hàng",
      ...value,
      slides: value.slides.map((slide) => ({ body: null, ...slide })),
    }),
  })
const run = (
  extra: Partial<Parameters<typeof suggestCarousel>[0]> = {},
  postText = "Cà phê muối mới ra mắt.",
) =>
  suggestCarousel({
    model,
    photoCount: 0,
    postText,
    profile,
    ...extra,
  })
const promptOf = (call = 0): string =>
  mocks.generateText.mock.calls[call][0].prompt

beforeEach(() => {
  mocks.generateText.mockReset()
})

describe("suggestCarousel", () => {
  test("without a kind the prompt asks the model to choose one, and returns its kind and reason", async () => {
    answer({ kind: "story", reason: "Có một câu chuyện", slides: slides(5) })

    const result = await run()

    expect(promptOf()).toContain('return it in "kind"')
    expect(result).toMatchObject({
      kind: "story",
      reason: "Có một câu chuyện",
    })
    expect(result.slides).toHaveLength(5)
  })

  test("a kind that was passed is used whatever the model says", async () => {
    answer({ kind: "story", slides: slides(5) })

    const result = await run({ kind: "educational" })

    expect(promptOf()).toContain('Use the "educational" structure')
    expect(result.kind).toBe("educational")
  })

  test("a placeholder in the post is returned as a missing fact", async () => {
    answer({ slides: slides(4) })

    const result = await run({}, "Cà phê muối, giá [GIÁ] cho cả nhà.")

    expect(result.missingFacts).toEqual(["GIÁ"])
  })

  test("a placeholder the model wrote in a slide is a missing fact too", async () => {
    answer({ slides: [...slides(3), { headline: "Chỉ [GIÁ] thôi" }] })

    expect((await run()).missingFacts).toEqual(["GIÁ"])
  })

  test("3 slides are asked again and then rejected when still too few", async () => {
    answer({ slides: slides(3) })
    answer({ slides: slides(3) })

    await expect(run()).rejects.toBeInstanceOf(PostStudioOutputError)
    expect(mocks.generateText).toHaveBeenCalledTimes(2)
  })

  test("9 slides are asked again and then rejected when still too many", async () => {
    answer({ slides: slides(9) })
    answer({ slides: slides(9) })

    await expect(run()).rejects.toBeInstanceOf(PostStudioOutputError)
  })

  test("a bad count that the second answer fixes is replaced", async () => {
    answer({ slides: slides(3) })
    answer({ slides: slides(6) })

    expect((await run()).slides).toHaveLength(6)
  })

  test("fromPhotos is not offered with fewer than 2 photos, and an answer that uses it is asked again", async () => {
    answer({ kind: "fromPhotos", slides: slides(4) })
    answer({ kind: "story", slides: slides(4) })

    const result = await run({ photoCount: 1 })

    expect(promptOf()).not.toContain('"fromPhotos"')
    expect(result.kind).toBe("story")
    expect(mocks.generateText).toHaveBeenCalledTimes(2)
  })

  test("fromPhotos without photos twice in a row is rejected, not relabelled", async () => {
    answer({ kind: "fromPhotos", slides: slides(4) })
    answer({ kind: "fromPhotos", slides: slides(4) })

    await expect(run({ photoCount: 0 })).rejects.toBeInstanceOf(
      PostStudioOutputError,
    )
  })

  test("a fromPhotos request without photos is treated as no request", async () => {
    answer({ kind: "story", slides: slides(4) })

    const result = await run({ kind: "fromPhotos", photoCount: 0 })

    expect(promptOf()).toContain('return it in "kind"')
    expect(result.kind).toBe("story")
  })

  test("3 photos give exactly 3 slides, and the prompt says so", async () => {
    answer({ kind: "fromPhotos", slides: slides(3) })

    const result = await run({ kind: "fromPhotos", photoCount: 3 })

    expect(promptOf()).toContain("exactly 3 slides")
    expect(result.slides).toHaveLength(3)
  })

  test("10 photos give an 8-slide fromPhotos (one per photo, at most 8)", async () => {
    answer({ kind: "fromPhotos", slides: slides(8) })

    const result = await run({ kind: "fromPhotos", photoCount: 10 })

    expect(promptOf()).toContain("exactly 8 slides")
    expect(result.slides).toHaveLength(8)
  })

  test("a fromPhotos answer with a different count than the photos is asked again", async () => {
    answer({ kind: "fromPhotos", slides: slides(5) })
    answer({ kind: "fromPhotos", slides: slides(3) })

    expect(
      (await run({ kind: "fromPhotos", photoCount: 3 })).slides,
    ).toHaveLength(3)
  })

  test("a model-chosen fromPhotos keeps the photo count, other kinds keep 4 to 8", async () => {
    answer({ kind: "fromPhotos", slides: slides(2) })

    const result = await run({ photoCount: 2 })

    expect(promptOf()).toContain("exactly 2 slides, one per photo")
    expect(result).toMatchObject({ kind: "fromPhotos" })
    expect(result.slides).toHaveLength(2)
  })

  test("an answer without a reason is asked again", async () => {
    answer({ reason: "  ", slides: slides(4) })
    answer({ reason: "Because", slides: slides(4) })

    expect((await run()).reason).toBe("Because")
  })

  test("a usable first answer is kept when the retry is unusable (9 slides)", async () => {
    const long = `${"từ ".repeat(40)}cuối`
    answer({ slides: [{ headline: long }, ...slides(3)] })
    answer({ slides: slides(9) })

    const result = await run()

    expect(mocks.generateText).toHaveBeenCalledTimes(2)
    expect(result.slides).toHaveLength(4)
    expect(result.slides[0].headline.length).toBeLessThanOrEqual(60)
  })

  test("an overlong headline is asked again, then cut at a word", async () => {
    const long = `${"từ ".repeat(40)}cuối`
    answer({ slides: [{ headline: long }, ...slides(3)] })
    answer({ slides: [{ headline: long }, ...slides(3)] })

    const result = await run()

    expect(mocks.generateText).toHaveBeenCalledTimes(2)
    expect(result.slides[0].headline.length).toBeLessThanOrEqual(60)
    expect(result.slides[0].headline.endsWith(" ")).toBe(false)
  })

  test("an empty body becomes null", async () => {
    answer({ slides: [{ body: "  ", headline: "A" }, ...slides(3)] })

    expect((await run()).slides[0].body).toBeNull()
  })

  test("the sales structure forbids inventing a customer quote", async () => {
    answer({ kind: "sales", slides: slides(5) })

    await run({ kind: "sales" })

    expect(promptOf()).toContain("never invent a customer quote")
  })

  test("the post text enters the prompt only inside a marked block", async () => {
    answer({ slides: slides(4) })

    await run()

    expect(promptOf()).toContain("=====BEGIN POST_TEXT=====")
    expect(promptOf()).toContain("Cà phê muối mới ra mắt.")
  })
})
