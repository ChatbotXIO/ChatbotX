import type {
  GraphOutcome,
  GraphRequest,
  SocialPublishRequest,
} from "@chatbotx.io/utils/social-publisher"
import { afterEach, describe, expect, test, vi } from "vitest"
import { instagramFacebookPublisher } from "../src/publisher"
import { createInstagramPublisher } from "../src/publisher-core"

type Sent = Record<string, string>

const publisherOf = (
  via: "instagram" | "instagramFacebook" = "instagramFacebook",
) => {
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
      via,
    }),
  }
}

const file = (mimeType = "image/jpeg") => ({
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
  media: [file()],
  options: {},
  text: "caption",
  ...overrides,
})

describe("paid partnership label", () => {
  const options = { paidPartnership: true }

  test("an image and a reel carry it, and nothing is sent when it is off", async () => {
    const { posts, publisher } = publisherOf()
    await publisher.publish(request({ options }))
    await publisher.publish(
      request({ contentType: "reel", media: [file("video/mp4")], options }),
    )
    await publisher.publish(request({ options: { paidPartnership: false } }))
    expect(posts.map((sent) => sent.is_paid_partnership)).toEqual([
      "true",
      "true",
      undefined,
    ])
  })

  test("a carousel carries it on the parent, never on an item", async () => {
    const { posts, publisher } = publisherOf()
    const first = await publisher.publish(
      request({ contentType: "carousel", media: [file(), file()], options }),
    )
    expect(posts.every((sent) => !("is_paid_partnership" in sent))).toBe(true)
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
    expect(posts[2].is_paid_partnership).toBe("true")
  })

  test("Instagram Login refuses the post instead of dropping the label", async () => {
    const { posts, publisher } = publisherOf("instagram")
    for (const contentType of ["image", "carousel"] as const) {
      expect(
        await publisher.publish(request({ contentType, options })),
      ).toMatchObject({
        category: "payloadInvalid",
        provablyNotCreated: true,
        status: "failed",
      })
    }
    expect(posts).toEqual([])
  })
})

describe("trial reel", () => {
  test.each([
    "instagram",
    "instagramFacebook",
  ] as const)("%s sends the graduation strategy, and nothing when it is off", async (via) => {
    const { posts, publisher } = publisherOf(via)
    for (const trialReel of ["MANUAL", "SS_PERFORMANCE", "off"]) {
      await publisher.publish(
        request({
          contentType: "reel",
          media: [file("video/mp4")],
          options: { trialReel },
        }),
      )
    }
    expect(posts.map((sent) => sent.trial_params)).toEqual([
      '{"graduation_strategy":"MANUAL"}',
      '{"graduation_strategy":"SS_PERFORMANCE"}',
      undefined,
    ])
  })
})

describe("a refusal that is about this post only", () => {
  const refuse = (error: Record<string, unknown>) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify({ error: { message: "no", ...error } }), {
            status: 400,
          }),
        ),
      ),
    )
  afterEach(() => vi.unstubAllGlobals())

  const stages = (options: Record<string, string | boolean>) => [
    instagramFacebookPublisher.publish(
      request({ contentType: "reel", media: [file("video/mp4")], options }),
    ),
    instagramFacebookPublisher.checkStatus({
      accessToken: "t",
      contentType: "reel",
      continuation: { containerId: "c1" },
      destinationExternalId: "ig1",
      options,
      text: null,
    }),
  ]

  test("an account not eligible for the label is not reported as without permission", async () => {
    refuse({ code: 10 })
    for (const result of await Promise.all(stages({ paidPartnership: true }))) {
      expect(result).toMatchObject({ category: "payloadInvalid" })
    }
    for (const result of await Promise.all(
      stages({ paidPartnership: false }),
    )) {
      expect(result).toMatchObject({ category: "permissionDenied" })
    }
  })

  test.each([
    2_207_078, 2_207_081,
  ])("trial reel refusal %i fails the post without limiting the account", async (subCode) => {
    refuse({ code: 9, error_subcode: subCode })
    for (const result of await Promise.all(stages({ trialReel: "MANUAL" }))) {
      expect(result).toMatchObject({
        category: "payloadInvalid",
        provablyNotCreated: true,
      })
      expect(result).not.toHaveProperty("scope")
    }
  })
})
