import { MAX_AI_STUDIO_BYTES } from "@chatbotx.io/utils/post-ai-studio"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  assertNotAiSeriesTemplate: vi.fn(),
  change: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostAiStudioRepository: { change: mocks.change },
}))
vi.mock("../src/social-post/ai-series-template", () => ({
  assertNotAiSeriesTemplate: mocks.assertNotAiSeriesTemplate,
}))

const { socialPostAiStudioService } = await import(
  "../src/social-post/ai-studio.service"
)

const update = (patch: Record<string, unknown>) =>
  socialPostAiStudioService.update({ id: "5", patch, workspaceId: "1" })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.assertNotAiSeriesTemplate.mockResolvedValue(undefined)
  mocks.change.mockResolvedValue({ aiStudio: null, kind: "changed" })
})

describe("socialPostAiStudioService.update", () => {
  test("sends keys to write and keys to remove apart, in one repository call", async () => {
    mocks.change.mockResolvedValue({
      aiStudio: { productId: "9", prompt: "cà phê" },
      kind: "changed",
    })

    const result = await update({ aiFilled: null, productId: "9" })

    expect(result).toEqual({ aiStudio: { productId: "9", prompt: "cà phê" } })
    expect(mocks.change).toHaveBeenCalledWith({
      guidedSavedAt: undefined,
      id: "5",
      maxBytes: MAX_AI_STUDIO_BYTES,
      removed: ["aiFilled"],
      removedIf: {},
      set: { productId: "9" },
      workspaceId: "1",
    })
  })

  test("a stored key that does not parse is dropped from the answer, the others stay", async () => {
    mocks.change.mockResolvedValue({
      aiStudio: { aiFilled: true, prompt: 3 },
      kind: "changed",
    })

    expect(await update({ aiFilled: true })).toEqual({
      aiStudio: { aiFilled: true },
    })
  })

  test("guided: null with expectGuidedSavedAt removes it only conditionally", async () => {
    await update({ expectGuidedSavedAt: 7, guided: null })

    expect(mocks.change).toHaveBeenCalledWith(
      expect.objectContaining({ guidedSavedAt: 7, removed: [], set: {} }),
    )
  })

  test("a job id removal that names its expected id is conditional, the others are not", async () => {
    await update({
      aiVideoJobId: null,
      expectJobIds: { mediaJobId: "7" },
      mediaJobId: null,
    })

    expect(mocks.change).toHaveBeenCalledWith(
      expect.objectContaining({
        removed: ["aiVideoJobId"],
        removedIf: { mediaJobId: "7" },
      }),
    )
  })

  test("without expectGuidedSavedAt, guided: null removes it for sure", async () => {
    await update({ guided: null })

    expect(mocks.change).toHaveBeenCalledWith(
      expect.objectContaining({
        guidedSavedAt: undefined,
        removed: ["guided"],
      }),
    )
  })

  test("the template of an AI series is refused before anything is written", async () => {
    mocks.assertNotAiSeriesTemplate.mockRejectedValue(new Error("template"))

    await expect(update({ aiFilled: true })).rejects.toThrow("template")
    expect(mocks.change).not.toHaveBeenCalled()
  })

  test("a post of another workspace or none is 404", async () => {
    mocks.change.mockResolvedValue({ kind: "notFound" })

    await expect(update({ aiFilled: true })).rejects.toMatchObject({
      httpStatusCode: 404,
    })
  })

  test("a post that is no longer a draft keeps nothing: removing is a no-op, setting is 409", async () => {
    mocks.change.mockResolvedValue({ kind: "notDraft" })

    expect(await update({ guided: null })).toEqual({ aiStudio: null })
    await expect(update({ aiFilled: true })).rejects.toMatchObject({
      code: "socialPostNotDraft",
      httpStatusCode: 409,
    })
  })

  test("a state over the size cap is 422, not 409", async () => {
    mocks.change.mockResolvedValue({ kind: "tooLarge" })

    await expect(update({ aiFilled: true })).rejects.toMatchObject({
      httpStatusCode: 422,
    })
  })
})
