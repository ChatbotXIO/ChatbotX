import { beforeEach, describe, expect, test, vi } from "vitest"
import { postStudioBriefs } from "./fixtures/post-studio-briefs"

const mocks = vi.hoisted(() => ({ generateText: vi.fn() }))

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocks.generateText,
}))

const {
  languageLine,
  suggestCarousel,
  writeImagePrompt,
  writeStoryboard,
  writeVideoPrompt,
} = await import("../src/server/post-studio")

const model = "model" as never
// The page writes Vietnamese; the post is for Japanese readers.
const profile = { ...postStudioBriefs[0].profile, language: "Vietnamese" }
const japanese = { code: "ja", name: "Japanese", source: "post" } as const
const postText = "Cà phê muối mới ra mắt."

const reply = (value: unknown) =>
  mocks.generateText.mockResolvedValueOnce({ text: JSON.stringify(value) })
const promptOf = (): string =>
  mocks.generateText.mock.calls.at(-1)?.[0].prompt ?? ""
const rulesOf = (): string =>
  promptOf().split("=====BEGIN PAGE_PROFILE=====")[0] ?? ""

beforeEach(() => {
  mocks.generateText.mockReset()
})

describe("languageLine", () => {
  test("names the post's language with its code, as a final choice", () => {
    const line = languageLine(japanese)
    expect(line).toContain("write in the post's language: Japanese (ja)")
    expect(line).toContain("This choice is final")
    expect(line).not.toContain("explicitly ask for a language")
  })

  test("the page's language is named as the page's", () => {
    expect(
      languageLine({ code: "vi", name: "Vietnamese", source: "page" }),
    ).toContain("otherwise write in the page's language: Vietnamese (vi)")
  })

  test("with no language known it falls back to the given source", () => {
    expect(languageLine(null)).toContain(
      "the language of the PAGE_PROFILE block and the other material",
    )
    expect(languageLine(null, "the language of the POST_TEXT block")).toContain(
      "otherwise write in the language of the POST_TEXT block",
    )
  })
})

describe("the steps made from a post's text write in the post's language", () => {
  test("carousel slides", async () => {
    reply({
      kind: "sales",
      reason: "Bán hàng",
      slides: Array.from({ length: 4 }, (_, index) => ({
        body: null,
        headline: `Slide ${index + 1}`,
      })),
    })
    await suggestCarousel({
      language: japanese,
      model,
      photoCount: 0,
      postText,
      profile,
    })
    expect(rulesOf()).toContain("the post's language: Japanese (ja)")
  })

  test("storyboard scenes", async () => {
    reply({ scenes: [{ text: "一" }, { text: "二" }, { text: "三" }] })
    await writeStoryboard({
      language: japanese,
      maxScenes: 8,
      model,
      postText,
      profile,
    })
    expect(rulesOf()).toContain("the post's language: Japanese (ja)")
  })

  test("the image description (altText)", async () => {
    reply({ altText: "コーヒー", prompt: "A cup of salted coffee" })
    await writeImagePrompt({
      aspect: "1:1",
      language: japanese,
      model,
      postText,
      profile,
    })
    expect(rulesOf()).toContain(
      "the post's language: Japanese (ja). This choice is final",
    )
  })

  test("the AI video's shot description is in English, set for the post's readers", async () => {
    reply({ prompt: "A slow push-in on a cup of coffee." })
    await writeVideoPrompt({
      hasStartImage: false,
      language: japanese,
      model,
      postText,
      profile,
    })
    expect(rulesOf()).toContain("Write the description in English")
    expect(rulesOf()).toContain("for people who read Japanese")
  })

  test("with no language known they write in the post text's language", async () => {
    reply({ scenes: [{ text: "a" }, { text: "b" }, { text: "c" }] })
    await writeStoryboard({
      language: null,
      maxScenes: 8,
      model,
      postText,
      profile: { ...profile, language: null },
    })
    expect(rulesOf()).toContain(
      "otherwise write in the language of the POST_TEXT block",
    )
  })
})
