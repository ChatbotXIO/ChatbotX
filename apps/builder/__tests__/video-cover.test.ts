import { describe, expect, it } from "vitest"
import type { ComposerState } from "@/features/social-posts/lib/composer-state"
import {
  chosenCoverImageId,
  chosenCoverMs,
  coverOptionsOf,
  defaultCoverMs,
  splitByCover,
  withCoverImage,
  withCoverMs,
} from "@/features/social-posts/lib/video-cover"

const target = (destinationId: string) => ({
  contentType: null,
  customised: false,
  destinationId,
  firstComment: "",
  media: null,
  options: {},
  parts: [],
  scheduledAt: null,
  text: "",
})
const state = {
  targets: [target("ig"), target("tt"), target("fb")],
} as unknown as ComposerState
const providers = { fb: "facebook", ig: "instagram", tt: "tiktok" } as const
const types = { fb: "video", ig: "reel", tt: "video" } as const
const split = splitByCover(
  state,
  (id) => providers[id as keyof typeof providers],
  (id) => types[id as keyof typeof types],
)

describe("video cover", () => {
  it("splits destinations by whether their network takes a cover frame", () => {
    expect(
      split.using.map(({ frameKey, imageKey }) => [frameKey, imageKey]),
    ).toEqual([
      ["thumbOffsetMs", "coverMediaFileId"],
      ["coverTimestampMs", undefined],
      [undefined, "coverMediaFileId"],
    ])
    expect(split.ignoring).toEqual([])
  })

  it("writes each network's own setting and reads it back", () => {
    const next = withCoverMs(state, split.using, 2500.7)
    expect(next.targets.map((item) => item.options)).toEqual([
      { thumbOffsetMs: 2500 },
      { coverTimestampMs: 2500 },
      {},
    ])
    expect(chosenCoverMs(next, split.using)).toBe(2500)
    expect(chosenCoverMs(state, split.using)).toBeNull()
  })

  it("a chosen frame of 0 ms is a choice, not an unset cover", () => {
    const next = withCoverMs(state, split.using, 0)
    expect(chosenCoverMs(next, split.using)).toBe(0)
  })

  it("writes an uploaded cover only where the network takes one, and clears it", () => {
    const next = withCoverImage(state, split.using, "file1")
    expect(next.targets.map((item) => item.options)).toEqual([
      { coverMediaFileId: "file1" },
      {},
      { coverMediaFileId: "file1" },
    ])
    expect(chosenCoverImageId(next, split.using)).toBe("file1")
    const cleared = withCoverImage(next, split.using, null)
    expect(cleared.targets.map((item) => item.options)).toEqual([{}, {}, {}])
    expect(chosenCoverImageId(cleared, split.using)).toBeNull()
  })

  it("an uploaded cover drops the frame where the network takes both, and keeps it elsewhere", () => {
    const framed = withCoverMs(state, split.using, 1500)
    const next = withCoverImage(framed, split.using, "file1")
    expect(next.targets.map((item) => item.options)).toEqual([
      { coverMediaFileId: "file1" },
      { coverTimestampMs: 1500 },
      { coverMediaFileId: "file1" },
    ])
  })

  it("a destination with its own files is covered on its own, not by the shared picker", () => {
    const own = {
      targets: [{ ...target("ig"), media: [] }, target("tt")],
    } as unknown as ComposerState
    const lookup = (id: string) => providers[id as keyof typeof providers]
    const kind = (id: string) => types[id as keyof typeof types]
    expect(
      splitByCover(own, lookup, kind).using.map((cover) => cover.destinationId),
    ).toEqual(["tt"])
    expect(
      splitByCover(own, lookup, kind, "ig").using.map(
        (cover) => cover.destinationId,
      ),
    ).toEqual(["ig"])
  })

  it("picks a frame a tenth in, at most a second", () => {
    expect(defaultCoverMs(5000)).toBe(500)
    expect(defaultCoverMs(60_000)).toBe(1000)
  })

  it("keeps only the cover settings when channel settings are dropped", () => {
    expect(coverOptionsOf({ shareToFeed: false, thumbOffsetMs: 900 })).toEqual({
      thumbOffsetMs: 900,
    })
  })
})
