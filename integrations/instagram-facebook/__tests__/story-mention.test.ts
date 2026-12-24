import { describe, expect, test, vi } from "vitest"
import {
  hasReelShare,
  hasStoryMention,
  receiveMessage,
} from "../src/handlers/message/incoming-message"

vi.mock("../src/apis/attachment", () => ({
  getMessageAttachmentEntity: vi.fn().mockResolvedValue(null),
}))

const receive = (message: Record<string, unknown>) =>
  receiveMessage({
    ctx: { auth: { metadata: { igId: "ig-1" } } } as never,
    data: {
      integrationType: "instagram",
      integrationIdentifier: "inbox-1",
      payload: {
        object: "instagram",
        entry: [
          {
            id: "ig-1",
            time: 1,
            messaging: [
              {
                sender: { id: "ig-user-1" },
                recipient: { id: "ig-1" },
                timestamp: 1,
                message: { mid: "mid-1", ...message },
              },
            ],
          },
        ],
      },
    },
  })

describe("Instagram story mentions", () => {
  test("marks a story_mention attachment with contentAttributes.type", async () => {
    const result = await receive({
      attachments: [
        { type: "story_mention", payload: { url: "https://cdn.test/s.jpg" } },
      ],
    })
    expect(result.message?.contentAttributes).toEqual({ type: "story_mention" })
    expect(result.message?.sourceId).toBe("mid-1")
  })

  test("leaves ordinary messages and story replies unchanged", async () => {
    const plain = await receive({ text: "hi" })
    expect(plain.message?.contentAttributes).toBeUndefined()

    const reply = await receive({
      text: "nice",
      reply_to: { story: { id: "story-1" } },
    })
    expect(reply.message?.contentAttributes).toEqual({
      type: "story_reply",
      story: { id: "story-1" },
    })
  })

  test("hasStoryMention only matches story_mention attachments", () => {
    expect(
      hasStoryMention({
        mid: "m",
        attachments: [{ type: "image", payload: {} }],
      }),
    ).toBe(false)
    expect(
      hasStoryMention({
        mid: "m",
        attachments: [{ type: "story_mention", payload: {} }],
      }),
    ).toBe(true)
  })
})

describe("Instagram reel shares", () => {
  test.each([
    "ig_reel",
    "reel",
  ])("marks a shared %s attachment as a reel share", async (type) => {
    const result = await receive({
      attachments: [{ type, payload: { url: "https://cdn.test/r.mp4" } }],
    })
    expect(result.message?.contentAttributes).toEqual({ type: "reel_share" })
  })

  test("a story mention wins over a reel in the same message", async () => {
    const result = await receive({
      attachments: [
        { type: "story_mention", payload: { url: "https://cdn.test/s.jpg" } },
        { type: "ig_reel", payload: { url: "https://cdn.test/r.mp4" } },
      ],
    })
    expect(result.message?.contentAttributes).toEqual({ type: "story_mention" })
  })

  test("hasReelShare ignores other attachments", () => {
    expect(
      hasReelShare({ mid: "m", attachments: [{ type: "video", payload: {} }] }),
    ).toBe(false)
  })
})

describe("Instagram shared locations", () => {
  // A location attachment has no url, so it yields no attachment and no text;
  // without a marker the message would be stored as an empty row.
  test("marks a location share as unsupported content and keeps the message", async () => {
    const result = await receive({
      attachments: [{ type: "location", payload: {} }],
    })

    expect(result.message?.sourceId).toBe("mid-1")
    expect(result.message?.text).toBeUndefined()
    expect(result.message?.attachments).toEqual([])
    expect(result.message?.contentAttributes).toEqual({
      type: "unsupported_content",
      channelContentType: "location",
    })
  })
})
