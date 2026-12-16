// @vitest-environment jsdom

import { beforeEach, describe, expect, test } from "vitest"
import {
  mediaSignature,
  moveMediaJobs,
  readMediaJob,
  remapMediaJobContexts,
  rememberMediaJob,
} from "../src/features/social-posts-ai/lib/media-job-memory"

const W = "ws-1"
const request = {
  kind: "carousel" as const,
  slides: [
    { body: null, headline: "A", mediaFileId: null, url: "https://x/p.png" },
  ],
}
const entry = (context: string) => ({
  context,
  idempotencyKey: "k1",
  jobId: null,
  request,
  startedAt: 1,
})

beforeEach(() => sessionStorage.clear())

describe("a carousel job in the job memory", () => {
  test("it is remembered per post, and follows the post when it is saved", () => {
    rememberMediaJob(W, "unsaved", "carousel", entry("[]"))

    moveMediaJobs(W, "unsaved", "post-1")

    expect(readMediaJob(W, "unsaved", "carousel")).toBeNull()
    expect(readMediaJob(W, "post-1", "carousel")?.request).toEqual(request)
  })

  test("the jobs of single pages follow the post too, each under its page", () => {
    rememberMediaJob(W, "unsaved:page-1", "carousel", entry("[]"))
    rememberMediaJob(W, "unsaved-other", "carousel", entry("[]"))

    moveMediaJobs(W, "unsaved", "post-1")

    expect(readMediaJob(W, "post-1:page-1", "carousel")).not.toBeNull()
    expect(readMediaJob(W, "unsaved:page-1", "carousel")).toBeNull()
    expect(readMediaJob(W, "unsaved-other", "carousel")).not.toBeNull()
  })

  test("a save that turns a product address into a library file rewrites its context", () => {
    const address = "https://x/p.png"
    rememberMediaJob(
      W,
      "post-1",
      "carousel",
      entry(mediaSignature([{ id: null, url: address }])),
    )

    remapMediaJobContexts(W, new Map([[address, { id: "lib-1" }]]))

    expect(readMediaJob(W, "post-1", "carousel")?.context).toBe(
      mediaSignature([{ id: "lib-1", url: address }]),
    )
  })

  test("the image and video jobs of the same post are not touched", () => {
    rememberMediaJob(W, "post-1", "video", entry("[]"))
    rememberMediaJob(W, "post-1", "carousel", entry("[]"))

    moveMediaJobs(W, "post-1", "post-2")

    expect(readMediaJob(W, "post-2", "video")).not.toBeNull()
    expect(readMediaJob(W, "post-2", "carousel")).not.toBeNull()
    expect(readMediaJob(W, "post-1", "video")).toBeNull()
  })
})
