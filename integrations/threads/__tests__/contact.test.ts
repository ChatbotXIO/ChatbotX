import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import { toChannelPostDetails } from "../src/apis/post"
import { API_URL } from "../src/constants"
import { contactHandlers } from "../src/handlers/contact"
import type { ThreadsAuthValue } from "../src/schema"

const auth = {
  tokens: { accessToken: "threads-token" },
  metadata: {
    threadsUserId: "threads-user-1",
    username: "chatbotx",
    version: "v1.0",
  },
} as ThreadsAuthValue

const ctx = { auth } as never

describe("toChannelPostDetails", () => {
  test("maps every field", () => {
    expect(
      toChannelPostDetails({
        id: "1",
        media_type: "IMAGE",
        media_url: "https://cdn.example/media.jpg",
        permalink: "https://threads.com/@a/post/x",
        text: "Hello",
        thumbnail_url: "https://cdn.example/thumb.jpg",
        timestamp: "2026-09-01T08:00:00+0000",
      }),
    ).toEqual({
      caption: "Hello",
      mediaType: "IMAGE",
      permalink: "https://threads.com/@a/post/x",
      publishedAt: new Date("2026-09-01T08:00:00+0000"),
      thumbnailUrl: "https://cdn.example/thumb.jpg",
    })
  })

  test("falls back to media_url and tolerates missing fields", () => {
    expect(
      toChannelPostDetails({ id: "1", media_url: "https://cdn.example/m.jpg" }),
    ).toEqual({
      caption: undefined,
      mediaType: undefined,
      permalink: undefined,
      publishedAt: null,
      thumbnailUrl: "https://cdn.example/m.jpg",
    })
  })
})

describe("contactHandlers.getPostDetails", () => {
  test("reads the post once and returns the neutral shape", async () => {
    let calls = 0
    server.use(
      http.get(`${API_URL}/v1.0/17841400000000001`, ({ request }) => {
        calls += 1
        expect(new URL(request.url).searchParams.get("access_token")).toBe(
          "threads-token",
        )
        return HttpResponse.json({
          id: "17841400000000001",
          permalink: "https://threads.com/@a/post/x",
          text: "Hi",
          timestamp: "2026-09-01T08:00:00+0000",
        })
      }),
    )

    await expect(
      contactHandlers.getPostDetails?.({
        ctx,
        data: { postId: "17841400000000001" },
      }),
    ).resolves.toMatchObject({
      caption: "Hi",
      permalink: "https://threads.com/@a/post/x",
    })
    expect(calls).toBe(1)
  })

  test("a Graph error propagates to the best-effort caller", async () => {
    server.use(
      http.get(`${API_URL}/v1.0/17841400000000002`, () =>
        HttpResponse.json(
          { error: { message: "Unsupported get request", code: 100 } },
          { status: 400 },
        ),
      ),
    )

    await expect(
      contactHandlers.getPostDetails?.({
        ctx,
        data: { postId: "17841400000000002" },
      }),
    ).rejects.toBeDefined()
  })
})
