import type {
  GraphOutcome,
  GraphRequest,
  SocialPublishRequest,
} from "@chatbotx.io/utils/social-publisher"
import { describe, expect, test, vi } from "vitest"
import {
  instagramFacebookPublisher,
  instagramPublisher,
} from "../src/publisher"
import { createInstagramPublisher } from "../src/publisher-core"

type Sent = Record<string, string>

/** A fake Graph transport: records every POST's params, answers with a container id. */
const fakeGraph = () => {
  const posts: Sent[] = []
  const callGraph = vi.fn((request: GraphRequest): Promise<GraphOutcome> => {
    if (request.method === "POST") {
      posts.push(request.params as Sent)
      return Promise.resolve({ data: { id: `c${posts.length}` }, ok: true })
    }
    return Promise.resolve({ data: { status_code: "FINISHED" }, ok: true })
  })
  return { callGraph, posts }
}

const publisherOf = () => {
  const graph = fakeGraph()
  return {
    ...graph,
    publisher: createInstagramPublisher({
      callGraph: graph.callGraph,
      canDelete: false,
      via: "instagram",
    }),
  }
}

const file = (aiGenerated: boolean, mimeType = "image/jpeg") => ({
  aiGenerated,
  altText: null,
  mimeType,
  url: "https://i.example/f",
})

const request = (
  overrides: Partial<SocialPublishRequest>,
): SocialPublishRequest => ({
  accessToken: "t",
  contentType: "image",
  destinationExternalId: "ig1",
  linkUrl: null,
  media: [file(true)],
  options: {},
  text: "caption",
  ...overrides,
})

describe("the shipped publishers", () => {
  test.each([
    ["instagram", instagramPublisher, "graph.instagram.com"],
    ["instagramFacebook", instagramFacebookPublisher, "graph.facebook.com"],
  ] as const)("the shipped %s publisher sends it on its own host", async (_key, publisher, host) => {
    const sent: { body: string; url: string }[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) => {
        sent.push({ body: String(init.body), url })
        return Promise.resolve(
          new Response(JSON.stringify({ id: "c1" }), { status: 200 }),
        )
      }),
    )
    await publisher.publish(request({}))
    vi.unstubAllGlobals()
    expect(sent[0].url).toContain(host)
    expect(new URLSearchParams(sent[0].body).get("is_ai_generated")).toBe(
      "true",
    )
  })
})

describe("when the AI label is sent", () => {
  test("an image with an AI file creates the container with is_ai_generated", async () => {
    const { posts, publisher } = publisherOf()
    await publisher.publish(request({}))
    expect(posts[0].is_ai_generated).toBe("true")
  })

  test("a reel with an AI file carries it too", async () => {
    const { posts, publisher } = publisherOf()
    await publisher.publish(
      request({ contentType: "reel", media: [file(true, "video/mp4")] }),
    )
    expect(posts[0].is_ai_generated).toBe("true")
  })

  test("a post without an AI file never sends the parameter", async () => {
    const { posts, publisher } = publisherOf()
    await publisher.publish(request({ media: [file(false)] }))
    await publisher.publish(
      request({ media: [{ ...file(false), aiGenerated: undefined }] }),
    )
    expect(posts.every((sent) => !("is_ai_generated" in sent))).toBe(true)
  })

  test("a story is not labelled: the reference does not list it there", async () => {
    const { posts, publisher } = publisherOf()
    await publisher.publish(request({ contentType: "story", text: null }))
    expect("is_ai_generated" in posts[0]).toBe(false)
  })

  test("a carousel labels the parent container only, never a child", async () => {
    const { posts, publisher } = publisherOf()
    const first = await publisher.publish(
      request({
        contentType: "carousel",
        media: [file(true), file(false)],
      }),
    )
    expect(posts).toHaveLength(2)
    expect(posts.every((sent) => !("is_ai_generated" in sent))).toBe(true)
    if (first.status !== "pending") {
      throw new Error("expected a pending carousel")
    }
    await publisher.checkStatus({
      accessToken: "t",
      contentType: "carousel",
      continuation: first.continuation,
      destinationExternalId: "ig1",
      options: {},
      text: "cap",
    })
    expect(posts[2].media_type).toBe("CAROUSEL")
    expect(posts[2].is_ai_generated).toBe("true")
  })

  test("a carousel of real photos has no label on the parent", async () => {
    const { posts, publisher } = publisherOf()
    const first = await publisher.publish(
      request({ contentType: "carousel", media: [file(false), file(false)] }),
    )
    if (first.status !== "pending") {
      throw new Error("expected a pending carousel")
    }
    await publisher.checkStatus({
      accessToken: "t",
      contentType: "carousel",
      continuation: first.continuation,
      destinationExternalId: "ig1",
      options: {},
      text: "cap",
    })
    expect(posts[2].media_type).toBe("CAROUSEL")
    expect("is_ai_generated" in posts[2]).toBe(false)
  })
})
