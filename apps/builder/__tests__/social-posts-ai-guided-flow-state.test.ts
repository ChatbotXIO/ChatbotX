import { describe, expect, test } from "vitest"
import {
  type AutoDraftResult,
  guidedFlowReducer,
  initialGuidedFlowState,
  toComposerState,
} from "../src/features/social-posts-ai/lib/guided-flow-state"
import {
  answeredIdea,
  ownIdea,
} from "../src/features/social-posts-ai/lib/guided-idea"

const idea = (id: string) => ({ ...ownIdea(id), id })
const start = initialGuidedFlowState(["d1", "d2"])
const providerOf = (id: string) => (id === "d1" ? "facebook" : "instagram")

const drafted = () => {
  let state = guidedFlowReducer(start, { idea: idea("a"), type: "pickIdea" })
  state = guidedFlowReducer(state, {
    openings: ["one", "two", "three"],
    type: "setOpenings",
  })
  return guidedFlowReducer(state, {
    missingFacts: ["PRICE"],
    type: "setDraft",
    variants: [
      { provider: "facebook", text: "Price [PRICE] today" },
      { provider: "instagram", text: "IG [PRICE]" },
    ],
  })
}

describe("guidedFlowReducer", () => {
  test("picking an idea moves to step 2", () => {
    expect(
      guidedFlowReducer(start, { idea: idea("a"), type: "pickIdea" }).step,
    ).toBe(2)
  })

  test("openings select the first one", () => {
    expect(drafted().opening).toBe("one")
  })

  test("picking another idea clears the opening and the draft", () => {
    const state = guidedFlowReducer(drafted(), {
      idea: idea("b"),
      type: "pickIdea",
    })
    expect([state.opening, state.openings, state.variants]).toEqual([
      null,
      [],
      [],
    ])
  })

  test("going back and picking the same idea keeps the choices", () => {
    const back = guidedFlowReducer(drafted(), { step: 1, type: "goTo" })
    const again = guidedFlowReducer(back, { idea: idea("a"), type: "pickIdea" })
    expect(again.step).toBe(2)
    expect(again.variants).toHaveLength(2)
    expect(again.opening).toBe("one")
  })

  test("another opening clears the draft so it is written again", () => {
    const state = guidedFlowReducer(drafted(), {
      opening: "two",
      type: "pickOpening",
    })
    expect(state.variants).toEqual([])
  })

  test("filling a fact updates every version and the gap list", () => {
    const state = guidedFlowReducer(drafted(), {
      name: "PRICE",
      type: "fillFact",
      value: "30k",
    })
    expect(state.variants.map((variant) => variant.text)).toEqual([
      "Price 30k today",
      "IG 30k",
    ])
    expect(state.missingFacts).toEqual([])
  })

  test("a hand edit that adds a gap is found by code", () => {
    const state = guidedFlowReducer(drafted(), {
      provider: "instagram",
      text: "IG [DATE]",
      type: "editVariant",
    })
    expect(state.missingFacts).toEqual(["PRICE", "DATE"])
  })

  test("choose for me jumps to the review with the server's picks", () => {
    const result: AutoDraftResult = {
      idea: idea("a"),
      media: [{ url: "https://example.com/p.jpg" }],
      missingFacts: [],
      needsBusinessDescription: false,
      opening: "hello",
      time: {
        at: "2030-01-01T04:00:00.000Z",
        basis: "general",
        reason: "emptyDay",
      },
      variants: [{ provider: "facebook", text: "hello" }],
    }
    const state = guidedFlowReducer(start, { result, type: "chooseForMe" })
    expect(state.step).toBe(5)
    expect(state.time).toEqual({ at: "2030-01-01T04:00:00.000Z" })
    expect(state.media[0]?.url).toBe("https://example.com/p.jpg")
  })

  test("going back to step 1 after choose for me keeps steps 2 to 5 open", () => {
    const reviewed = guidedFlowReducer(start, {
      result: {
        idea: idea("a"),
        media: [],
        missingFacts: [],
        needsBusinessDescription: false,
        opening: "hello",
        time: null,
        variants: [{ provider: "facebook", text: "hello" }],
      },
      type: "chooseForMe",
    })
    const back = guidedFlowReducer(reviewed, { step: 1, type: "goTo" })

    expect(back).toMatchObject({ furthestStep: 5, step: 1 })
    expect(back.idea?.id).toBe("a")
  })

  test("another idea or another opening closes the steps built on the old one", () => {
    const atTime = guidedFlowReducer(drafted(), { step: 4, type: "goTo" })
    const backToOne = guidedFlowReducer(atTime, { step: 1, type: "goTo" })

    expect(
      guidedFlowReducer(backToOne, { idea: idea("a"), type: "pickIdea" })
        .furthestStep,
    ).toBe(4)
    expect(
      guidedFlowReducer(backToOne, { idea: idea("b"), type: "pickIdea" })
        .furthestStep,
    ).toBe(2)
    const backToTwo = guidedFlowReducer(atTime, { step: 2, type: "goTo" })
    expect(
      guidedFlowReducer(backToTwo, { opening: "two", type: "pickOpening" })
        .furthestStep,
    ).toBe(2)
  })
})

describe("toComposerState", () => {
  test("a page takes the words of its network: the first follows the post's text, another network keeps its own", () => {
    const composer = toComposerState(drafted(), providerOf)
    expect(composer.targets.map((target) => target.text)).toEqual([
      "",
      "IG [PRICE]",
    ])
    expect(composer.text).toBe("Price [PRICE] today")
  })
})

describe("answeredIdea", () => {
  test("adds the answers to the brief and clears the question", () => {
    const asked = { ...idea("a"), needsInput: "What discount?" }
    const result = answeredIdea(asked, ["Buy 1 get 1", " "])
    expect(result.needsInput).toBeNull()
    expect(result.brief).toContain("Buy 1 get 1")
  })
})
