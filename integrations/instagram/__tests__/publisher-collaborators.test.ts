import type {
  GraphOutcome,
  GraphRequest,
  SocialPublishRequest,
} from "@chatbotx.io/utils/social-publisher"
import { describe, expect, test, vi } from "vitest"
import { createInstagramPublisher } from "../src/publisher-core"

type Sent = Record<string, string>

const publisherOf = () => {
  const posts: Sent[] = []
  const callGraph = vi.fn((request: GraphRequest): Promise<GraphOutcome> => {
    if (request.method === "POST") {
      posts.push(request.params as Sent)
      return Promise.resolve({ data: { id: `c${posts.length}` }, ok: true })
    }
    return Promise.resolve({ data: { status_code: "FINISHED" }, ok: true })
  })
  return {
    posts,
    publisher: createInstagramPublisher({
      callGraph,
      canDelete: false,
      via: "instagram",
    }),
  }
}

const file = (mimeType = "image/jpeg") => ({
  altText: null,
  mimeType,
  url: "https://i.example/f",
})

const options = { collaborators: "@shop.a, shop_b shop.a" }

const request = (
  overrides: Partial<SocialPublishRequest>,
): SocialPublishRequest => ({
  accessToken: "t",
  contentType: "image",
  destinationExternalId: "ig1",
  linkUrl: null,
  media: [file()],
  options,
  text: "caption",
  ...overrides,
})

describe("collaborators", () => {
  test("an image and a reel send the usernames as a JSON list, without @ or repeats", async () => {
    const { posts, publisher } = publisherOf()
    await publisher.publish(request({}))
    await publisher.publish(
      request({ contentType: "reel", media: [file("video/mp4")] }),
    )
    expect(posts[0].collaborators).toBe('["shop.a","shop_b"]')
    expect(posts[1].collaborators).toBe('["shop.a","shop_b"]')
  })

  test("none named sends nothing", async () => {
    const { posts, publisher } = publisherOf()
    await publisher.publish(request({ options: { collaborators: "" } }))
    expect("collaborators" in posts[0]).toBe(false)
  })

  test("a carousel names them on the parent, never on an item", async () => {
    const { posts, publisher } = publisherOf()
    const first = await publisher.publish(
      request({ contentType: "carousel", media: [file(), file()] }),
    )
    expect(posts.every((sent) => !("collaborators" in sent))).toBe(true)
    if (first.status !== "pending") {
      throw new Error("expected a pending carousel")
    }
    await publisher.checkStatus({
      accessToken: "t",
      contentType: "carousel",
      continuation: first.continuation,
      destinationExternalId: "ig1",
      options,
      text: "cap",
    })
    expect(posts[2].media_type).toBe("CAROUSEL")
    expect(posts[2].collaborators).toBe('["shop.a","shop_b"]')
  })
})
