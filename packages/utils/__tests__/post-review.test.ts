import { describe, expect, test } from "vitest"
import { enabledContentTypes } from "../src/post-publishing"
import { acceptsImages, isVideoOnly, reviewIssuesOf } from "../src/post-review"

const target = (
  provider: "facebook" | "tiktok" | "threads",
  code: string,
  mediaCount = 0,
) => ({
  destinationId: `${provider}-1`,
  issues: [{ code, message: code }],
  mediaCount,
  provider,
})

describe("reviewIssuesOf", () => {
  test("a text over the limit reads tooLong for its own destination", () => {
    expect(reviewIssuesOf([target("threads", "textTooLong")])).toEqual([
      { code: "tooLong", destinationId: "threads-1", detail: "textTooLong" },
    ])
  })

  test("a missing file is mediaRequired only without files and only where images are taken", () => {
    const needsFile = reviewIssuesOf([target("facebook", "mediaTooFew")])
    const hasFile = reviewIssuesOf([target("facebook", "mediaTooFew", 1)])

    expect(needsFile.map((issue) => issue.code)).toEqual(["mediaRequired"])
    expect(hasFile).toEqual([])
    // A network that takes only videos: a picture would not help.
    expect(
      reviewIssuesOf([target("tiktok", "mediaTooFew")]).map(
        (issue) => issue.code,
      ),
    ).toEqual(["channelUnsupported"])
    expect(acceptsImages("tiktok")).toBe(
      reviewIssuesOf([target("tiktok", "mediaTooFew")]).some(
        (issue) => issue.code === "mediaRequired",
      ),
    )
  })

  test.each([
    "mediaTooMany",
    "mediaTooLarge",
    "mediaTooShort",
    "mediaTooLong",
    "mediaResolutionTooLow",
    "mediaAspectRatioNotSupported",
    "mediaProcessingFailed",
  ])("a file publishing refuses (%s) is in the review", (code) => {
    expect(reviewIssuesOf([target("facebook", code, 1)])).toEqual([
      { code: "channelUnsupported", destinationId: "facebook-1", detail: code },
    ])
  })

  test("issues that are not a review matter are left out", () => {
    expect(reviewIssuesOf([target("threads", "optionsInvalid")])).toEqual([])
  })
})

describe("isVideoOnly", () => {
  test("is read from the rules: a network that takes a video and no image", () => {
    expect(isVideoOnly("tiktok")).toBe(
      !acceptsImages("tiktok") && enabledContentTypes("tiktok").length > 0,
    )
    expect(isVideoOnly("tiktok")).toBe(true)
    expect(isVideoOnly("facebook")).toBe(false)
    expect(isVideoOnly("threads")).toBe(false)
  })
})
