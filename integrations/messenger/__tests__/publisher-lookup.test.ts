import type {
  SocialPublishRequest,
  SocialPublishStatusRequest,
} from "@chatbotx.io/utils/social-publisher"
import { afterEach, describe, expect, test, vi } from "vitest"
import { facebookPublisher } from "../src/publisher"

const PAGE = "page1"
const EPOCH_MS = /^\d+$/
const SINCE = new Date("2026-12-15T10:00:00Z")
const TEXT = "Hôm nay mở cửa lại, mời mọi người ghé!"
const after = (seconds: number) =>
  new Date(SINCE.getTime() + seconds * 1000).toISOString()

const stubFetch = (handler: (url: string) => Response | Error) => {
  const fetchMock = vi.fn((url: string) => {
    const result = handler(url)
    return result instanceof Error
      ? Promise.reject(result)
      : Promise.resolve(result)
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status })

const post = (overrides: Record<string, unknown> = {}) => ({
  created_time: after(5),
  from: { id: PAGE },
  id: "page1_9",
  is_published: true,
  message: TEXT,
  permalink_url: "https://www.facebook.com/page1/posts/9",
  ...overrides,
})

const lookUp = async (overrides: Partial<SocialPublishStatusRequest> = {}) =>
  await facebookPublisher.checkStatus({
    accessToken: "token",
    contentType: "text",
    continuation: { lookupSince: String(SINCE.getTime()) },
    destinationExternalId: PAGE,
    options: {},
    text: TEXT,
    ...overrides,
  })
const lastRead = {
  continuation: { absentReads: "4", lookupSince: String(SINCE.getTime()) },
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("a publish whose answer was lost", () => {
  const request: SocialPublishRequest = {
    accessToken: "token",
    contentType: "text",
    destinationExternalId: PAGE,
    linkUrl: null,
    media: [],
    options: {},
    text: TEXT,
  }

  test.each([
    ["a dropped connection", () => new Error("socket hang up")],
    ["a server error", () => json({ error: { code: 1, message: "x" } }, 500)],
    ["an answer without an id", () => json({})],
  ])("%s starts looking for the post instead of failing", async (_name, answer) => {
    stubFetch(answer)

    const result = await facebookPublisher.publish(request)

    expect(result).toMatchObject({
      continuation: { lookupSince: expect.stringMatching(EPOCH_MS) },
      status: "pending",
    })
  })

  test("a refusal that proves nothing was created stays a failure", async () => {
    stubFetch(() => json({ error: { code: 190, message: "x" } }, 400))

    expect(await facebookPublisher.publish(request)).toMatchObject({
      provablyNotCreated: true,
      status: "failed",
    })
  })
})

describe("looking for the post on the Page", () => {
  test("the same text published since the attempt is adopted with its link", async () => {
    const fetchMock = stubFetch(() =>
      json({ data: [post({ id: "other", message: "Bài khác" }), post()] }),
    )

    expect(await lookUp()).toEqual({
      externalPostId: "page1_9",
      permalink: "https://www.facebook.com/page1/posts/9",
      status: "published",
    })
    expect(fetchMock.mock.calls[0]?.[0]).toContain("/page1/feed?")
  })

  test.each([
    ["the same text from yesterday", post({ created_time: after(-86_400) })],
    ["an unpublished copy", post({ is_published: false })],
    ["a visitor's post", post({ from: { id: "visitor" } })],
    ["another text", post({ message: "Bài khác" })],
  ])("%s is not the post", async (_name, other) => {
    stubFetch(() => json({ data: [other] }))

    expect(await lookUp(lastRead)).toMatchObject({
      code: "post_not_on_page",
      provablyNotCreated: true,
    })
  })

  test("one empty read is not proof: it reads again, then adopts a post listed late", async () => {
    stubFetch(() => json({ data: [] }))
    expect(await lookUp()).toMatchObject({
      continuation: { absentReads: "1" },
      status: "pending",
    })

    stubFetch(() => json({ data: [post()] }))
    expect(await lookUp(lastRead)).toMatchObject({ status: "published" })
  })

  test("a post that differs only in punctuation waits for a person: $10.0 is not $100", async () => {
    stubFetch(() => json({ data: [post({ message: "Price: $10.0" })] }))

    expect(await lookUp({ text: "Price: $100" })).toMatchObject({
      code: "post_lookup_unclear",
    })
  })

  test("other spacing is the same text", async () => {
    stubFetch(() =>
      json({ data: [post({ message: ` ${TEXT.replace(",", ", ")}\n` })] }),
    )

    expect(await lookUp()).toMatchObject({ status: "published" })
  })

  test("two posts with the text wait for a person", async () => {
    stubFetch(() => json({ data: [post(), post({ id: "page1_10" })] }))

    expect(await lookUp()).toMatchObject({
      code: "post_lookup_unclear",
      provablyNotCreated: false,
    })
  })

  test("a post without text waits for a person when the Page has any new post", async () => {
    stubFetch(() => json({ data: [post({ message: undefined })] }))

    expect(await lookUp({ contentType: "image", text: null })).toMatchObject({
      code: "post_lookup_unclear",
      provablyNotCreated: false,
    })
  })

  test.each([
    ["a post without text", { text: null }, []],
    ["a post whose text was found once", {}, [post()]],
  ])("%s is never settled from a full page: another one may be behind it", async (_name, overrides, own) => {
    const visitors = Array.from({ length: 100 - own.length }, (_, index) =>
      post({ from: { id: "visitor" }, id: `v${index}`, message: "x" }),
    )
    stubFetch(() => json({ data: [...own, ...visitors] }))

    expect(await lookUp({ ...lastRead, ...overrides })).toMatchObject({
      code: "post_lookup_unclear",
    })
  })

  test("a full page of newer posts may hide the post, so a person decides", async () => {
    const posts = Array.from({ length: 100 }, (_, index) =>
      post({ from: { id: "visitor" }, id: `v${index}`, message: "x" }),
    )
    stubFetch(() => json({ data: posts }))

    expect(await lookUp(lastRead)).toMatchObject({
      code: "post_lookup_unclear",
    })
  })

  test.each([
    ["a network error", () => new Error("x")],
    ["a rate limit", () => json({ error: { code: 4, message: "x" } }, 400)],
    ["an unknown answer", () => json({ data: "?" })],
  ])("%s while reading keeps looking", async (_name, answer) => {
    stubFetch(answer)

    expect(await lookUp(lastRead)).toMatchObject({
      ...lastRead,
      status: "pending",
    })
  })

  test("a Page that cannot be read (a refused token) waits for a person", async () => {
    stubFetch(() => json({ error: { code: 190, message: "x" } }, 400))

    expect(await lookUp()).toMatchObject({
      category: "authFailed",
      provablyNotCreated: false,
    })
  })

  test("a video is adopted by its post id, like any other post, and is never called missing", async () => {
    stubFetch(() =>
      json({
        data: [post({})],
      }),
    )
    expect(await lookUp({ contentType: "video" })).toMatchObject({
      externalPostId: "page1_9",
    })

    stubFetch(() => json({ data: [] }))
    expect(await lookUp({ contentType: "video", ...lastRead })).toMatchObject({
      status: "pending",
    })
  })

  test.each([
    ["no new photo story", -3600, "post_not_on_page"],
    ["a new photo story", 5, "post_lookup_unclear"],
  ])("a photo story with %s", async (_name, seconds, code) => {
    const fetchMock = stubFetch(() =>
      json({
        data: [
          {
            creation_time: SINCE.getTime() / 1000 + seconds,
            media_type: "photo",
          },
        ],
      }),
    )

    expect(
      await lookUp({ contentType: "story", text: null, ...lastRead }),
    ).toMatchObject({ code })
    expect(fetchMock.mock.calls[0]?.[0]).toContain("/page1/stories?")
  })
})
