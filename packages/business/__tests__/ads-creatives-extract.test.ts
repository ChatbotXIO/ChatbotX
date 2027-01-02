import type { AdCreative } from "@chatbotx.io/integration-facebook-ads"
import { describe, expect, test } from "vitest"
import { extractCreativeContent } from "../src/ads-creatives/extract"

const creative = (overrides: Partial<AdCreative> = {}): AdCreative => ({
  id: "cr-1",
  ...overrides,
})

describe("extractCreativeContent", () => {
  test("an image: the full image wins over the story picture and the thumbnail", () => {
    const content = extractCreativeContent(
      creative({
        object_type: "PHOTO",
        image_url: "https://cdn/full.jpg",
        thumbnail_url: "https://cdn/thumb.jpg",
        body: "Buy now",
        title: "Sale",
        object_story_spec: {
          photo_data: { caption: "Caption", url: "https://cdn/photo.jpg" },
        },
      }),
    )

    expect(content).toEqual({
      format: "image",
      text: "Buy now",
      title: "Sale",
      thumbnailUrl: "https://cdn/full.jpg",
      videoId: null,
      assetCounts: null,
    })
  })

  test("a video: the video id and the story's image or the thumbnail", () => {
    const content = extractCreativeContent(
      creative({
        object_type: "VIDEO",
        thumbnail_url: "https://cdn/thumb.jpg",
        object_story_spec: {
          video_data: {
            video_id: "v1",
            title: "Clip",
            message: "Watch",
            image_url: "https://cdn/poster.jpg",
          },
        },
      }),
    )

    expect(content).toMatchObject({
      format: "video",
      videoId: "v1",
      text: "Watch",
      title: "Clip",
      thumbnailUrl: "https://cdn/poster.jpg",
    })
  })

  test("a video id alone (no story) is a video", () => {
    expect(
      extractCreativeContent(
        creative({ video_id: "v9", thumbnail_url: "https://cdn/t.jpg" }),
      ),
    ).toMatchObject({
      format: "video",
      videoId: "v9",
      thumbnailUrl: "https://cdn/t.jpg",
    })
  })

  test("a carousel beats an image and a video, and shows its first card's picture", () => {
    const content = extractCreativeContent(
      creative({
        video_id: "v1",
        thumbnail_url: "https://cdn/thumb.jpg",
        object_story_spec: {
          link_data: {
            message: "Swipe",
            picture: "https://cdn/p.jpg",
            child_attachments: [
              { picture: "https://cdn/c1.jpg", name: "One" },
              { picture: "https://cdn/c2.jpg" },
            ],
          },
        },
      }),
    )

    expect(content).toMatchObject({
      format: "carousel",
      text: "Swipe",
      thumbnailUrl: "https://cdn/c1.jpg",
      assetCounts: null,
    })
  })

  test("a dynamic creative beats everything and counts its assets (not their combinations)", () => {
    const content = extractCreativeContent(
      creative({
        thumbnail_url: "https://cdn/thumb.jpg",
        object_story_spec: {
          link_data: { child_attachments: [{ picture: "https://cdn/c.jpg" }] },
        },
        asset_feed_spec: {
          images: [{ url: "https://cdn/i1.jpg" }, { hash: "h2" }],
          videos: [{ video_id: "v1", thumbnail_url: "https://cdn/vt.jpg" }],
          bodies: [{ text: "First body" }, { text: "Second" }],
          titles: [{ text: "Headline" }],
        },
      }),
    )

    expect(content).toEqual({
      format: "dynamic",
      text: "First body",
      title: "Headline",
      thumbnailUrl: "https://cdn/i1.jpg",
      videoId: "v1",
      assetCounts: { images: 2, videos: 1, bodies: 2, titles: 1 },
    })
  })

  test("text: the body first, else the story's message, and the title falls back to the story's name", () => {
    expect(
      extractCreativeContent(
        creative({
          object_type: "STATUS",
          object_story_spec: {
            link_data: { message: "Story text", name: "Name" },
          },
        }),
      ),
    ).toMatchObject({
      format: "text",
      text: "Story text",
      title: "Name",
      thumbnailUrl: null,
    })
    expect(
      extractCreativeContent(
        creative({
          body: "Body wins",
          object_story_spec: { text_data: { message: "Other" } },
        }),
      ).text,
    ).toBe("Body wins")
    expect(
      extractCreativeContent(
        creative({
          object_story_spec: { text_data: { message: "Status update" } },
        }),
      ),
    ).toMatchObject({ format: "text", text: "Status update" })
  })

  test("a share post shows its story picture, not the tiny thumbnail, and is an image", () => {
    const content = extractCreativeContent(
      creative({
        object_type: "SHARE",
        thumbnail_url: "https://cdn/21x21.jpg",
        object_story_spec: {
          link_data: { message: "Shared", picture: "https://cdn/share.jpg" },
        },
      }),
    )

    expect(content).toMatchObject({
      format: "image",
      thumbnailUrl: "https://cdn/share.jpg",
    })
  })

  test("a share post with only a tiny thumbnail keeps the thumbnail: a small image is normal, not missing", () => {
    const content = extractCreativeContent(
      creative({
        object_type: "SHARE",
        thumbnail_url: "https://cdn/21x21.jpg",
        object_story_spec: { link_data: { message: "Shared" } },
      }),
    )

    expect(content).toMatchObject({
      format: "image",
      thumbnailUrl: "https://cdn/21x21.jpg",
      text: "Shared",
    })
  })

  test("an image hash in the story is an image even without a URL", () => {
    expect(
      extractCreativeContent(
        creative({ object_story_spec: { link_data: { image_hash: "abc" } } }),
      ).format,
    ).toBe("image")
  })

  test("nothing to show is unknown, and a blank text is no text", () => {
    expect(extractCreativeContent(creative())).toEqual({
      format: "unknown",
      text: null,
      title: null,
      thumbnailUrl: null,
      videoId: null,
      assetCounts: null,
    })
    expect(extractCreativeContent(creative({ body: "   " })).format).toBe(
      "unknown",
    )
  })

  test.each([
    ["an empty image_url", ""],
    ["an image_url that is not https", "http://cdn/plain.jpg"],
  ])("%s is no image: the creative is text", (_name, imageUrl) => {
    const content = extractCreativeContent(
      creative({
        image_url: imageUrl,
        object_story_spec: { link_data: { message: "Only words" } },
      }),
    )

    expect(content).toMatchObject({
      format: "text",
      thumbnailUrl: null,
      text: "Only words",
    })
  })

  test("only https images are shown", () => {
    expect(
      extractCreativeContent(
        creative({
          image_url: "http://cdn/plain.jpg",
          thumbnail_url: "javascript:alert(1)",
        }),
      ).thumbnailUrl,
    ).toBeNull()
  })
})
