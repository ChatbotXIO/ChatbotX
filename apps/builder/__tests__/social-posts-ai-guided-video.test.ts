// @vitest-environment jsdom

import { socialPostAiStudioSchema } from "@chatbotx.io/utils/post-ai-studio"
import { describe, expect, test } from "vitest"
import {
  guidedFlowReducer,
  initialGuidedFlowState,
  toComposerState,
} from "../src/features/social-posts-ai/lib/guided-flow-state"

const RESULT = {
  idea: null,
  media: [],
  missingFacts: [],
  needsBusinessDescription: false,
  opening: "Opening",
  scenes: [{ text: "One" }, { text: "Two" }, { text: "Three" }],
  time: null,
  variants: [{ provider: "tiktok" as const, text: "words" }],
}

describe("guided flow scenes", () => {
  test("the suggested scenes of a video-only draft become editable scenes at the review", () => {
    const state = guidedFlowReducer(initialGuidedFlowState(["d1"]), {
      result: RESULT,
      type: "chooseForMe",
    })

    expect(state.step).toBe(5)
    expect(state.scenes).toEqual([
      { file: null, text: "One" },
      { file: null, text: "Two" },
      { file: null, text: "Three" },
    ])
  })

  test("a draft with no suggestion leaves the scenes unset", () => {
    const { scenes: _scenes, ...withoutScenes } = RESULT
    const state = guidedFlowReducer(initialGuidedFlowState(["d1"]), {
      result: withoutScenes,
      type: "chooseForMe",
    })

    expect(state.scenes).toBeUndefined()
  })

  test("the seller's edits to the scenes are kept, and survive being stored with the draft", () => {
    const edited = guidedFlowReducer(initialGuidedFlowState(["d1"]), {
      scenes: [{ file: null, text: "Mine" }],
      type: "setScenes",
    })

    const stored = socialPostAiStudioSchema.parse(
      JSON.parse(JSON.stringify({ guided: { savedAt: 1, state: edited } })),
    )

    expect(stored.guided?.state.scenes).toEqual([{ file: null, text: "Mine" }])
  })

  test("files a save made of addresses are swapped into the flow's shared files, and only those", () => {
    const address = {
      id: null,
      kind: "image" as const,
      mimeType: "image/*",
      name: "p",
      url: "https://shop.example.com/p.jpg",
    }
    const kept = {
      ...address,
      id: "own",
      url: "https://cdn.example.com/own.jpg",
    }
    const library = {
      ...address,
      id: "m1",
      url: "https://cdn.example.com/m1.jpg",
    }

    const next = guidedFlowReducer(
      { ...initialGuidedFlowState(["d1"]), media: [address, kept] },
      { saved: new Map([[address.url, library]]), type: "savedFiles" },
    )

    expect(next.media.map((file) => file.id)).toEqual(["m1", "own"])
  })

  test("a video made for the pages that take video only is their own file; the shared images stay", () => {
    const image = {
      id: "i1",
      kind: "image" as const,
      mimeType: "image/png",
      name: "a.png",
      url: "https://cdn.example.com/a.png",
    }
    const video = {
      id: "v1",
      kind: "video" as const,
      mimeType: "video/mp4",
      name: "v.mp4",
      url: "https://cdn.example.com/v.mp4",
    }
    const state = {
      ...initialGuidedFlowState(["fb", "tt"]),
      media: [image],
      variants: [
        { provider: "facebook" as const, text: "fb words" },
        { provider: "tiktok" as const, text: "tt words" },
      ],
      videoMedia: [video],
    }

    const composer = toComposerState(state, (id) =>
      id === "tt" ? "tiktok" : "facebook",
    )

    expect(composer.media).toEqual([image])
    expect(
      composer.targets.map((target) => [target.destinationId, target.media]),
    ).toEqual([
      ["fb", null],
      ["tt", [video]],
    ])
  })
})
