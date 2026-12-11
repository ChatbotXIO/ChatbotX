import { afterEach, beforeEach, describe, expect, test } from "vitest"
import {
  type ComposerState,
  EMPTY_COMPOSER_STATE,
  toggleDestination,
} from "../src/features/social-posts/lib/composer-state"
import {
  applyRewrite,
  draftTextSignature,
  fillMissingFact,
  missingFactsOf,
  readTypedPrompt,
  rememberTypedPrompt,
  rewriteRequestOf,
  withShownVersions,
} from "../src/features/social-posts-ai/lib/prompt-draft"

const stateWith = (
  text: string,
  targets: { id: string; text: string; customised?: boolean }[],
): ComposerState => ({
  ...targets.reduce(
    (state, target) => toggleDestination(state, target.id),
    EMPTY_COMPOSER_STATE,
  ),
  targets: targets.map((target) => ({
    ...toggleDestination(EMPTY_COMPOSER_STATE, target.id).targets[0],
    customised: target.customised ?? true,
    text: target.text,
  })),
  text,
})

const providerOf = (id: string) => (id === "ig" ? "instagram" : "facebook")

describe("missing facts", () => {
  test("lists each gap once across the shared text and every destination", () => {
    const state = stateWith("Giảm [MỨC GIẢM]", [
      { id: "fb", text: "Giảm [MỨC GIẢM] tại [ĐỊA CHỈ]" },
      { id: "ig", text: "Giảm [MỨC GIẢM]" },
    ])

    expect(missingFactsOf(state)).toEqual(["MỨC GIẢM", "ĐỊA CHỈ"])
  })

  test("a markdown link is not a gap", () => {
    expect(missingFactsOf(stateWith("Xem [thêm](https://a.vn)", []))).toEqual(
      [],
    )
  })

  test("the answer replaces the gap in the shared text and in every destination, and only that gap", () => {
    const state = stateWith("Giảm [MỨC GIẢM] ([ĐỊA CHỈ])", [
      { id: "fb", text: "Giảm [MỨC GIẢM] ($1 [MỨC GIẢM])" },
      { id: "ig", text: "[MỨC GIẢM]" },
    ])

    const filled = fillMissingFact(state, "MỨC GIẢM", "20% $&")

    expect(filled.text).toBe("Giảm 20% $& ([ĐỊA CHỈ])")
    expect(filled.targets.map((target) => target.text)).toEqual([
      "Giảm 20% $& ($1 20% $&)",
      "20% $&",
    ])
    expect(missingFactsOf(filled)).toEqual(["ĐỊA CHỈ"])
  })
})

describe("rewrite", () => {
  test("one version per channel goes to that channel's targets", () => {
    const state = stateWith("old", [
      { id: "fb", text: "old fb" },
      { id: "ig", text: "old ig" },
    ])

    const next = applyRewrite(
      state,
      [
        { provider: "facebook", text: "new fb" },
        { provider: "instagram", text: "new ig" },
      ],
      providerOf,
    )

    expect(next.text).toBe("new fb")
    expect(next.targets.map((target) => target.text)).toEqual([
      "new fb",
      "new ig",
    ])
  })

  test("one version without a channel is the text everywhere and clears the old per-destination text", () => {
    const state = stateWith("old", [{ id: "fb", text: "old fb" }])

    const next = applyRewrite(
      state,
      [{ provider: null, text: "new" }],
      providerOf,
    )

    expect(next.text).toBe("new")
    expect(next.targets[0]?.text).toBe("")
  })

  test("one version without a channel turns the channel's own text off, so the box is not left on and empty", () => {
    const state = stateWith("old", [{ id: "fb", text: "old fb" }])

    const next = applyRewrite(
      state,
      [{ provider: null, text: "new" }],
      providerOf,
    )

    expect(next.targets[0]?.customised).toBe(false)
  })

  test("a destination that follows the shared content is not switched to its own text", () => {
    const base = stateWith("old", [{ id: "fb", text: "", customised: false }])
    const own = {
      ...base,
      targets: base.targets.map((target) => ({
        ...target,
        customised: false,
        options: { privacyLevel: "SELF_ONLY" },
      })),
    }

    const next = applyRewrite(
      own,
      [{ provider: null, text: "new" }],
      providerOf,
    )

    expect(next.targets[0]?.customised).toBe(false)
  })

  test("but a destination with its own files, options or type stays customised", () => {
    const base = stateWith("old", [{ id: "fb", text: "old fb" }])
    const own = (change: Record<string, unknown>) => ({
      ...base,
      targets: base.targets.map((target) => ({ ...target, ...change })),
    })

    for (const change of [
      { options: { privacyLevel: "SELF_ONLY" } },
      { media: [] },
      { contentType: "reel" },
    ]) {
      const next = applyRewrite(
        own(change),
        [{ provider: null, text: "new" }],
        providerOf,
      )

      expect(next.targets[0]?.customised).toBe(true)
      expect(next.targets[0]?.text).toBe("")
    }
  })

  test("an empty answer leaves the post as it is", () => {
    const state = stateWith("old", [{ id: "fb", text: "old fb" }])

    expect(applyRewrite(state, [], providerOf)).toBe(state)
  })

  test("a rewrite always edits the current text, so values the seller filled in stay, and two channels ask for one version each", () => {
    const state = stateWith("current", [{ id: "fb", text: "current fb" }])

    const request = rewriteRequestOf({
      destinationIds: ["fb", "ig"],
      previous: ["earlier"],
      providers: ["facebook", "instagram"],
      state,
    })

    expect(request).not.toHaveProperty("brief")
    expect(request).toMatchObject({
      mode: "rewrite",
      perNetwork: true,
      previous: ["earlier"],
      text: "current",
    })
  })

  test("shown versions accumulate without repeats and only the latest 3 the server uses are kept", () => {
    const many = ["v0", "v1", "v2", "v3"]

    const next = withShownVersions(many, stateWith("fresh", []))

    expect(next).toEqual(["v2", "v3", "fresh"])
    expect(withShownVersions(next, stateWith("fresh", []))).toEqual(next)
  })

  test("the signature changes when any destination's words change", () => {
    const state = stateWith("a", [{ id: "fb", text: "b" }])

    expect(draftTextSignature(state)).not.toBe(
      draftTextSignature(stateWith("a", [{ id: "fb", text: "c" }])),
    )
  })
})

describe("the sentence typed in the Posts page box", () => {
  beforeEach(() => sessionStorage.clear())
  afterEach(() => sessionStorage.clear())

  test("the typed sentence survives leaving the page and is dropped when emptied", () => {
    rememberTypedPrompt("w1", "xin chào")
    expect(readTypedPrompt("w1")).toBe("xin chào")

    rememberTypedPrompt("w1", "")

    expect(readTypedPrompt("w1")).toBe("")
  })
})
