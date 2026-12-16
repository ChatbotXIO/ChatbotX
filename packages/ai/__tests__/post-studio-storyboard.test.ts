import { beforeEach, describe, expect, test, vi } from "vitest"
import { postStudioBriefs } from "./fixtures/post-studio-briefs"

const mocks = vi.hoisted(() => ({ generateText: vi.fn() }))

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocks.generateText,
}))

const { PostStudioOutputError, writeStoryboard } = await import(
  "../src/server/post-studio"
)

const model = "model" as never
const profile = postStudioBriefs[0].profile
const answer = (scenes: string[]) =>
  mocks.generateText.mockResolvedValueOnce({
    text: JSON.stringify({ scenes: scenes.map((text) => ({ text })) }),
  })
const run = () =>
  writeStoryboard({
    maxScenes: 6,
    model,
    postText: "Cà phê muối mới ra mắt, thử ngay hôm nay.",
    profile,
  })

beforeEach(() => {
  mocks.generateText.mockReset()
})

describe("writeStoryboard", () => {
  test("returns the scenes the model wrote, trimmed", async () => {
    answer(["  Cà phê muối  ", "Béo mặn", "Thử ngay"])

    await expect(run()).resolves.toEqual({
      scenes: [
        { text: "Cà phê muối" },
        { text: "Béo mặn" },
        { text: "Thử ngay" },
      ],
    })
  })

  test("keeps at most the scenes the server allows, and says so in the prompt", async () => {
    answer(["1", "2", "3", "4", "5", "6", "7", "8"])

    const scenes = (
      await writeStoryboard({
        maxScenes: 4,
        model,
        postText: "t",
        profile,
      })
    ).scenes

    expect(scenes).toHaveLength(4)
    expect(mocks.generateText.mock.calls[0][0].prompt).toContain(
      "between 3 and 4 scenes",
    )
  })

  test("keeps at most 6 scenes", async () => {
    answer(["1", "2", "3", "4", "5", "6", "7", "8"])

    expect((await run()).scenes).toHaveLength(6)
  })

  test("asks once more when fewer than 3 scenes came back, then throws if still short", async () => {
    answer(["Một"])
    answer(["Một", "Hai"])

    await expect(run()).rejects.toBeInstanceOf(PostStudioOutputError)
    expect(mocks.generateText).toHaveBeenCalledTimes(2)
  })

  test("a sentence over 120 characters is asked again, and cut at a word when it is still long", async () => {
    const long = `${"từ ".repeat(60)}cuối`
    answer([long, "Hai", "Ba"])
    answer([long, "Hai", "Ba"])

    const { scenes } = await run()

    expect(mocks.generateText).toHaveBeenCalledTimes(2)
    expect(scenes[0].text.length).toBeLessThanOrEqual(120)
    expect(scenes[0].text.endsWith(" ")).toBe(false)
  })

  test("a usable first answer with a long sentence is kept when the retry is too short", async () => {
    answer([`${"từ ".repeat(60)}cuối`, "Hai", "Ba"])
    answer(["Một"])

    const { scenes } = await run()

    expect(scenes).toHaveLength(3)
    expect(scenes[0].text.length).toBeLessThanOrEqual(120)
  })

  test("the post text enters the prompt only inside a marked block", async () => {
    answer(["Một", "Hai", "Ba"])

    await run()

    const prompt: string = mocks.generateText.mock.calls[0][0].prompt
    expect(prompt).toContain("=====BEGIN POST_TEXT=====")
    expect(prompt).toContain("Cà phê muối mới ra mắt")
  })
})
