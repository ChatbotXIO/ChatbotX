import { describe, expect, test } from "vitest"
import { type MediaSpec, normalisePublishTarget } from "../src/post-publishing"
import type { SocialContentType, SocialProvider } from "../src/social-account"

const MEGABYTE = 1024 * 1024
const image = (overrides: Partial<MediaSpec> = {}): MediaSpec => ({
  durationMs: null,
  kind: "image",
  mimeType: "image/jpeg",
  size: 1000,
  ...overrides,
})
const video = (durationMs: number): MediaSpec => ({
  durationMs,
  kind: "video",
  mimeType: "video/mp4",
  size: 1000,
})
const times = (count: number, file: MediaSpec): MediaSpec[] =>
  Array.from({ length: count }, () => file)

type Post = { media?: MediaSpec[]; text?: string | null }
const issuesOf = (
  [provider, contentType]: [SocialProvider, SocialContentType],
  post: Post,
) =>
  normalisePublishTarget({
    contentType,
    linkUrl: null,
    media: post.media ?? [],
    options: {},
    provider,
    text: post.text ?? null,
  }).issues

/** The last value each documented limit accepts, and the first one it refuses. */
describe("documented limits at their edge", () => {
  test.each<[string, [SocialProvider, SocialContentType], Post, Post]>([
    [
      "Facebook photo, 4 MB",
      ["facebook", "image"],
      { media: [image({ size: 4 * MEGABYTE })] },
      { media: [image({ size: 4 * MEGABYTE + 1 })] },
    ],
    [
      "Facebook photos, at least 2",
      ["facebook", "carousel"],
      { media: times(2, image()) },
      { media: times(1, image()) },
    ],
    [
      "Facebook photos, at most 10",
      ["facebook", "carousel"],
      { media: times(10, image()) },
      { media: times(11, image()) },
    ],
    [
      "Facebook reel, at least 3 s",
      ["facebook", "reel"],
      { media: [video(3000)] },
      { media: [video(2999)] },
    ],
    [
      "Facebook reel, at most 90 s",
      ["facebook", "reel"],
      { media: [video(90_000)] },
      { media: [video(90_001)] },
    ],
    [
      "Facebook video story, at most 60 s",
      ["facebook", "story"],
      { media: [video(60_000)] },
      { media: [video(60_001)] },
    ],
    [
      "Instagram picture, 8 MB",
      ["instagram", "image"],
      { media: [image({ size: 8 * MEGABYTE })] },
      { media: [image({ size: 8 * MEGABYTE + 1 })] },
    ],
    [
      "Instagram picture, no taller than 4:5",
      ["instagram", "image"],
      { media: [image({ height: 1000, width: 800 })] },
      { media: [image({ height: 1000, width: 780 })] },
    ],
    [
      "Instagram picture, no wider than 1.91:1",
      ["instagram", "image"],
      { media: [image({ height: 1000, width: 1910 })] },
      { media: [image({ height: 1000, width: 1940 })] },
    ],
    [
      "Instagram caption, 2,200 characters",
      ["instagram", "image"],
      { media: [image()], text: "a".repeat(2200) },
      { media: [image()], text: "a".repeat(2201) },
    ],
    [
      "Instagram files, at most 20",
      ["instagram", "carousel"],
      { media: times(20, image()) },
      { media: times(21, image()) },
    ],
    [
      "Threads text, 500 characters",
      ["threads", "text"],
      { text: "a".repeat(500) },
      { text: "a".repeat(501) },
    ],
    [
      "Threads files, at most 20",
      ["threads", "carousel"],
      { media: times(20, image()) },
      { media: times(21, image()) },
    ],
    [
      "Threads video, 5 minutes",
      ["threads", "video"],
      { media: [video(300_000)] },
      { media: [video(300_001)] },
    ],
  ])("%s", (_name, target, fits, refused) => {
    expect(issuesOf(target, fits)).toEqual([])
    expect(issuesOf(target, refused)).toHaveLength(1)
  })
})
