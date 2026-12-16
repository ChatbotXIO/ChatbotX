// @vitest-environment jsdom

import { beforeEach, describe, expect, test } from "vitest"
import {
  attachJobIdToRequest,
  forgetMediaJob,
  forgetMediaJobByRequest,
  forgetMediaJobs,
  mediaSignature,
  moveMediaJobs,
  readMediaJob,
  remapMediaJobContexts,
  rememberMediaJob,
} from "../src/features/social-posts-ai/lib/media-job-memory"
import {
  areScenesValid,
  scenePictures,
  sceneRequestOf,
  scenesFromText,
} from "../src/features/social-posts-ai/lib/video-scenes"

// The server's most scenes (`getStatus` `limits.maxScenes`): passed in, never assumed.
const MAX = 6

describe("scenesFromText", () => {
  test("makes one scene per sentence, 3 to 6", () => {
    const scenes = scenesFromText(
      "Mặn mặn, béo béo. Uống một lần là nhớ! Ghé quán thử nha? Có chỗ ngồi. Mở đến khuya. Giá tốt. Thêm một câu.",
      MAX,
    )

    expect(scenes).toHaveLength(6)
    expect(scenes[0]).toEqual({ file: null, text: "Mặn mặn, béo béo." })
  })

  test("a short post is cut at commas, then padded to three scenes", () => {
    const cut = scenesFromText("Cà phê muối, lạnh, béo. Ghé quán.", MAX)
    const padded = scenesFromText("Ghé quán thử nha.", MAX)

    expect(cut.length).toBeGreaterThanOrEqual(3)
    expect(padded).toHaveLength(3)
    expect(areScenesValid(cut, MAX)).toBe(true)
    expect(areScenesValid(padded, MAX)).toBe(true)
  })

  test("an emoji after a sentence is not a scene of its own (it would be read aloud, and paid)", () => {
    const scenes = scenesFromText(
      "Bạn muốn lịch sự? Hãy thử quần jean. ✨\n\nThêm đôi giày da. 👞\n---\nCòn bạn? 💬",
      6,
    )
    expect(scenes.map((scene) => scene.text)).toEqual([
      "Bạn muốn lịch sự?",
      "Hãy thử quần jean.",
      "Thêm đôi giày da.",
      "Còn bạn?",
    ])
  })

  test("a link and hashtags are left out: a voice would spell them aloud", () => {
    const scenes = scenesFromText(
      "Trời mưa rồi. Ghé uống cacao nha. Giá 35.000đ. https://shop.vn/menu #cacao #trờimưa",
      6,
    )
    expect(scenes.map((scene) => scene.text)).toEqual([
      "Trời mưa rồi.",
      "Ghé uống cacao nha.",
      "Giá 35.000đ.",
    ])
  })

  test("never makes more scenes than the server allows", () => {
    const text = "Một. Hai. Ba. Bốn. Năm. Sáu. Bảy."

    expect(scenesFromText(text, 4)).toHaveLength(4)
    expect(scenesFromText(text, 12)).toHaveLength(7)
  })

  test("a long sentence ends at a whole clause, not in the middle of the next one", () => {
    const [first] = scenesFromText(
      "Mỗi dáng quần kể một câu chuyện riêng: baggy unisex cho người thích tự do, ống rộng lưng cao cho nét cổ điển, skinny cho sự gọn gàng, rách gối cho chất đường phố. Chọn đúng dáng. Bạn thích dáng nào?",
      MAX,
    )

    expect(first.text).toBe(
      "Mỗi dáng quần kể một câu chuyện riêng: baggy unisex cho người thích tự do, ống rộng lưng cao cho nét cổ điển",
    )
  })

  test("a sentence over the limit is cut at a word, never in half", () => {
    const long = `${"từ ".repeat(80)}hết.`
    const [first] = scenesFromText(long, MAX)

    expect(first.text.length).toBeLessThanOrEqual(120)
    expect(first.text.endsWith(" ")).toBe(false)
  })
})

describe("scene pictures", () => {
  const image = (id: string | null, name = id ?? "product") => ({
    id,
    kind: "image" as const,
    mimeType: "image/png",
    name,
    url: `https://cdn.example.com/${name}.png`,
  })
  const video = {
    id: "v",
    kind: "video" as const,
    mimeType: "video/mp4",
    name: "v",
    url: "https://cdn.example.com/v.mp4",
  }

  test("the post's library images come first, then a product's, each once, never a video", () => {
    const pictures = scenePictures([
      image(null, "product"),
      video,
      image("a"),
      image("a"),
      image("b"),
    ])

    expect(pictures.map((file) => file.name)).toEqual(["a", "b", "product"])
  })

  test("every scene starts with a picture of the post, round and round, so nothing is drawn by default", () => {
    const scenes = scenesFromText("One. Two. Three. Four.", MAX, [image("a")])

    expect(scenes.map((scene) => scene.file?.id)).toEqual(["a", "a", "a", "a"])
    expect(
      scenesFromText("One. Two. Three.", MAX, [image("a"), image("b")]).map(
        (scene) => scene.file?.id,
      ),
    ).toEqual(["a", "b", "a"])
  })

  test("a post with no picture leaves the scenes to be drawn", () => {
    expect(
      scenesFromText("One. Two. Three.", MAX).every(
        (scene) => scene.file === null,
      ),
    ).toBe(true)
  })

  test("a product image is sent by its address (imported for free), a library file by its id", () => {
    const request = sceneRequestOf(
      scenesFromText("One. Two. Three.", MAX, [
        image("a"),
        image(null, "product"),
      ]),
    )

    expect(request).toEqual([
      { mediaFileId: "a", text: "One." },
      {
        mediaFileId: null,
        text: "Two.",
        url: "https://cdn.example.com/product.png",
      },
      { mediaFileId: "a", text: "Three." },
    ])
  })
})

describe("scene request", () => {
  test("sends a library file's id, a product image's address, and null for a scene the AI draws", () => {
    const request = sceneRequestOf([
      {
        file: {
          id: "f1",
          kind: "image",
          mimeType: "image/png",
          name: "a",
          url: "https://x/a.png",
        },
        text: " One ",
      },
      {
        file: {
          id: null,
          kind: "image",
          mimeType: "image/*",
          name: "p",
          url: "https://x/p.png",
        },
        text: "Two",
      },
      { file: null, text: "Three" },
    ])

    expect(request).toEqual([
      { mediaFileId: "f1", text: "One" },
      { mediaFileId: null, text: "Two", url: "https://x/p.png" },
      { mediaFileId: null, text: "Three" },
    ])
  })

  test("is valid only with 3 up to the server's most non-empty scenes within the limit", () => {
    const scene = (text: string) => ({ file: null, text })

    expect(areScenesValid([scene("a"), scene("b")], MAX)).toBe(false)
    expect(areScenesValid([scene("a"), scene("b"), scene(" ")], MAX)).toBe(
      false,
    )
    expect(
      areScenesValid([scene("a"), scene("b"), scene("x".repeat(121))], MAX),
    ).toBe(false)
    expect(areScenesValid([scene("a"), scene("b"), scene("c")], MAX)).toBe(true)
    expect(areScenesValid([scene("a"), scene("b"), scene("c")], 2)).toBe(false)
  })
})

describe("media job memory", () => {
  beforeEach(() => sessionStorage.clear())
  const entry = (jobId: string | null) => ({
    context: "ctx",
    idempotencyKey: "key-1",
    jobId,
    request: null,
    startedAt: 1,
  })

  test("a job is remembered per post and kind, and forgotten once used", () => {
    rememberMediaJob("w", "p1", "image", entry("j1"))
    rememberMediaJob("w", "p1", "video", entry("j2"))

    expect(readMediaJob("w", "p1", "image")?.jobId).toBe("j1")
    expect(readMediaJob("w", "p2", "image")).toBeNull()

    forgetMediaJob("w", "p1", "image")

    expect(readMediaJob("w", "p1", "image")).toBeNull()
    expect(readMediaJob("w", "p1", "video")?.jobId).toBe("j2")
  })

  test("a request in flight is kept with its key and no job id yet", () => {
    rememberMediaJob("w", "p1", "image", {
      ...entry(null),
      request: { aspect: "1:1", kind: "image", text: "Salt coffee" },
    })

    expect(readMediaJob("w", "p1", "image")).toMatchObject({
      idempotencyKey: "key-1",
      jobId: null,
      request: { kind: "image", text: "Salt coffee" },
    })
  })

  test("a post that gets an id takes its jobs along", () => {
    rememberMediaJob("w", "guided-x", "video", entry("j9"))

    moveMediaJobs("w", "guided-x", "post-7")

    expect(readMediaJob("w", "post-7", "video")?.jobId).toBe("j9")
    expect(readMediaJob("w", "guided-x", "video")).toBeNull()
  })

  test("an answer finds its request wherever it is now, and leaves no orphan", () => {
    rememberMediaJob("w", "guided-x", "image", {
      ...entry(null),
      idempotencyKey: "key-7",
    })
    moveMediaJobs("w", "guided-x", "post-7")

    const updated = attachJobIdToRequest("w", "image", "key-7", "job-3")

    expect(updated?.jobId).toBe("job-3")
    expect(readMediaJob("w", "post-7", "image")?.jobId).toBe("job-3")
    expect(readMediaJob("w", "guided-x", "image")).toBeNull()
    expect(sessionStorage.length).toBe(1)
  })

  test("an answer for a request that is no longer remembered writes nothing", () => {
    rememberMediaJob("w", "p1", "image", {
      ...entry(null),
      idempotencyKey: "other",
    })
    rememberMediaJob("w", "p1", "video", {
      ...entry(null),
      idempotencyKey: "key-8",
    })

    expect(attachJobIdToRequest("w", "image", "key-8", "job-9")).toBeNull()
    expect(readMediaJob("w", "p1", "image")?.jobId).toBeNull()
    expect(readMediaJob("w", "p1", "video")?.jobId).toBeNull()
  })

  test("a refused request is forgotten wherever a save moved it, and no other entry is touched", () => {
    rememberMediaJob("w", "guided-x", "video", {
      ...entry(null),
      idempotencyKey: "key-5",
    })
    rememberMediaJob("w", "guided-x", "image", {
      ...entry(null),
      idempotencyKey: "key-6",
    })
    moveMediaJobs("w", "guided-x", "post-7")

    forgetMediaJobByRequest("w", "video", "key-5")

    expect(readMediaJob("w", "post-7", "video")).toBeNull()
    expect(readMediaJob("w", "post-7", "image")?.idempotencyKey).toBe("key-6")
  })

  test("a save that made library files of addresses rewrites the contexts that named the addresses", () => {
    rememberMediaJob("w", "p1", "video", {
      ...entry("j1"),
      context: mediaSignature([
        { id: "own", url: "u0" },
        { id: null, url: "https://shop/p.jpg" },
      ]),
    })
    rememberMediaJob("w", "p1", "image", {
      ...entry("j2"),
      context: "not json",
    })

    remapMediaJobContexts("w", new Map([["https://shop/p.jpg", { id: "m1" }]]))

    expect(readMediaJob("w", "p1", "video")?.context).toBe(
      mediaSignature([
        { id: "own", url: "u0" },
        { id: "m1", url: "x" },
      ]),
    )
    expect(readMediaJob("w", "p1", "image")?.context).toBe("not json")
  })

  test("a post closed without a save drops its jobs", () => {
    rememberMediaJob("w", "composer-x", "image", entry("j1"))
    rememberMediaJob("w", "composer-x", "video", entry("j2"))

    forgetMediaJobs("w", "composer-x")

    expect(readMediaJob("w", "composer-x", "image")).toBeNull()
    expect(readMediaJob("w", "composer-x", "video")).toBeNull()
  })

  test("an entry that is not ours reads as nothing", () => {
    sessionStorage.setItem("posts-ai-media-job:w:p1:image", "{not json")
    expect(readMediaJob("w", "p1", "image")).toBeNull()
    sessionStorage.setItem("posts-ai-media-job:w:p1:image", '{"jobId":"j1"}')
    expect(readMediaJob("w", "p1", "image")).toBeNull()
  })

  test("the media signature tells a change of files from none", () => {
    const file = (id: string | null, url: string) => ({ id, url })

    expect(mediaSignature([file("a", "u1")])).toBe(
      mediaSignature([file("a", "other")]),
    )
    expect(mediaSignature([file("a", "u1")])).not.toBe(mediaSignature([]))
    expect(mediaSignature([file(null, "u1")])).not.toBe(
      mediaSignature([file(null, "u2")]),
    )
  })
})
