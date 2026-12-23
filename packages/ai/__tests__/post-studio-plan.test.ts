import { beforeEach, describe, expect, test, vi } from "vitest"
import { factsForBrief, postStudioBriefs } from "./fixtures/post-studio-briefs"

const mocks = vi.hoisted(() => ({ generateText: vi.fn() }))

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateText: mocks.generateText,
}))

const { PostStudioOutputError, suggestPlan } = await import(
  "../src/server/post-studio"
)
const { assignPlanFormats, planFormatsFor } = await import(
  "@chatbotx.io/utils/post-plan"
)

const model = "model" as never
const salted = postStudioBriefs[0]

const answer = (value: unknown) =>
  mocks.generateText.mockResolvedValueOnce({ text: JSON.stringify(value) })
const promptOf = (call: number): string =>
  mocks.generateText.mock.calls[call]?.[0].prompt ?? ""

const slotsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    date: `2026-12-${String(8 + index).padStart(2, "0")}`,
    time: "11:00",
  }))

const item = (slot: number, extra: Record<string, unknown> = {}) => ({
  brief: `Brief ${slot}`,
  channelPostId: null,
  commentIndexes: null,
  needsInput: null,
  productId: null,
  slot,
  source: "pageFit",
  title: `Idea ${slot}`,
  ...extra,
})

const props = (
  count: number,
  extra: Partial<Parameters<typeof suggestPlan>[0]> = {},
) => ({
  claimFacts: factsForBrief(salted),
  excludeTitles: [],
  formats: ["image", "carousel", "video"] as const,
  model,
  occasions: [],
  profile: salted.profile,
  slots: slotsOf(count),
  sources: salted.sources,
  ...extra,
})

beforeEach(() => {
  mocks.generateText.mockReset()
})

describe("suggestPlan", () => {
  test("never builds on the shop's catalog: no product is sent and a product idea is dropped", async () => {
    answer({
      ideas: [item(1, { productId: "p-salted", source: "product" }), item(2)],
    })
    answer({ ideas: [item(1)] })

    const plan = await suggestPlan(props(2))

    expect(promptOf(0)).not.toContain("=====BEGIN PRODUCTS=====")
    expect(promptOf(0)).toContain("best-selling product ids: none")
    expect(plan.every((p) => p.idea.source !== "product")).toBe(true)
  })

  test("returns one idea per slot, in slot order, with distinct titles and the slot's date and time", async () => {
    answer({ ideas: [3, 1, 2, 4].map((n) => item(n)) })

    const plan = await suggestPlan(props(4))

    expect(plan.map((p) => p.idea.title)).toEqual([
      "Idea 1",
      "Idea 2",
      "Idea 3",
      "Idea 4",
    ])
    expect(plan.map((p) => p.date)).toEqual(slotsOf(4).map((s) => s.date))
    expect(new Set(plan.map((p) => p.idea.title)).size).toBe(4)
    expect(mocks.generateText).toHaveBeenCalledTimes(1)
  })

  test("formats alternate with at most two of a kind in a row", async () => {
    answer({ ideas: [1, 2, 3, 4, 5, 6, 7].map((n) => item(n)) })

    const plan = await suggestPlan(props(7))

    const formats = plan.map((p) => p.format)
    expect(new Set(formats).size).toBeGreaterThan(1)
    expect(formats).toEqual(
      assignPlanFormats(["image", "carousel", "video"], 7),
    )
    for (let i = 2; i < formats.length; i++) {
      expect(
        formats[i] === formats[i - 1] && formats[i] === formats[i - 2],
      ).toBe(false)
    }
  })

  test("a video-only destination makes every slot a video", async () => {
    answer({ ideas: [1, 2, 3].map((n) => item(n)) })

    const plan = await suggestPlan(
      props(3, { formats: planFormatsFor(["tiktok"]) }),
    )

    expect(plan.map((p) => p.format)).toEqual(["video", "video", "video"])
    expect(promptOf(0)).toContain("| video")
  })

  test("a slot on an occasion day gets an occasion idea that asks a question", async () => {
    const occasion = { date: "2026-12-09", id: "x", name: "Sale 12/12" }
    answer({
      ideas: [
        item(1),
        item(2, {
          needsInput: "Quán giảm bao nhiêu phần trăm?",
          source: "occasion",
        }),
      ],
    })

    const plan = await suggestPlan(props(2, { occasions: [occasion] }))

    expect(plan[1].idea.source).toBe("occasion")
    expect(plan[1].idea.needsInput).toBe("Quán giảm bao nhiêu phần trăm?")
    expect(promptOf(0)).toContain("OCCASION: Sale 12/12")
  })

  test("asks once more for just the slots whose idea does not fit, then fills them", async () => {
    const occasion = { date: "2026-12-09", id: "x", name: "Sale 12/12" }
    answer({
      ideas: [
        item(1),
        // An occasion slot with a plain idea, and no question: not usable.
        item(2),
      ],
    })
    answer({
      ideas: [
        item(2, {
          needsInput: "Quán giảm bao nhiêu?",
          source: "occasion",
          title: "Sale cuối năm",
        }),
      ],
    })

    const plan = await suggestPlan(props(2, { occasions: [occasion] }))

    expect(mocks.generateText).toHaveBeenCalledTimes(2)
    expect(plan[1].idea.title).toBe("Sale cuối năm")
    // The second call asks only for slot 2 and shows the title already used.
    expect(promptOf(1)).toContain("exactly one item for each slot, 1 in all")
    expect(promptOf(1)).toContain("Idea 1")
  })

  test("an occasion idea on a day that is not an occasion is not used", async () => {
    answer({ ideas: [item(1, { needsInput: "q", source: "occasion" })] })
    answer({ ideas: [item(1, { title: "Khác" })] })

    const plan = await suggestPlan(props(1))

    expect(plan[0].idea.source).toBe("pageFit")
    expect(mocks.generateText).toHaveBeenCalledTimes(2)
  })

  test("drops a repeated title and a title the seller already saw", async () => {
    answer({
      ideas: [
        item(1, { title: "Cà phê muối" }),
        item(2, { title: "cà phê muối" }),
      ],
    })
    answer({ ideas: [item(2, { title: "Món mới" })] })

    const plan = await suggestPlan(props(2))

    expect(plan.map((p) => p.idea.title)).toEqual(["Cà phê muối", "Món mới"])
  })

  test("throws when a slot is still empty after the second call", async () => {
    answer({ ideas: [item(1)] })
    answer({ ideas: [] })

    await expect(suggestPlan(props(2))).rejects.toBeInstanceOf(
      PostStudioOutputError,
    )
    expect(mocks.generateText).toHaveBeenCalledTimes(2)
  })

  test("keeps seller text and page data inside marked blocks", async () => {
    answer({ ideas: [item(1)] })

    await suggestPlan(props(1, { excludeTitles: ["Cũ"] }))

    expect(promptOf(0)).toContain("=====BEGIN PAGE_PROFILE=====")
    expect(promptOf(0)).toContain("=====BEGIN SLOTS=====")
    expect(promptOf(0)).toContain("=====BEGIN ALREADY_SHOWN=====")
  })
})
