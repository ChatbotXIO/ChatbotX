// @vitest-environment node
import { createTranslator } from "next-intl"
import { describe, expect, test } from "vitest"
import messages from "../messages/en.json"
import viMessages from "../messages/vi.json"
import {
  resolveCallPreviewKind,
  resolveLastMessagePreview,
} from "../src/features/conversations/queries/resolve-last-message-preview"

const t = createTranslator({ locale: "en", messages })

const callMessage = (
  overrides: Partial<{
    status: "completed" | "failed" | "rejected" | "canceled"
    direction: "userInitiated" | "businessInitiated"
    durationSeconds: number
  }> = {},
) =>
  ({
    text: "Voice call",
    contentAttributes: {
      type: "whatsapp_call",
      direction: "userInitiated",
      status: "completed",
      ...overrides,
    },
  }) as never

describe("resolveLastMessagePreview inbound cart", () => {
  const cartMessage = (itemCount: number) =>
    ({
      text: "Received order\nsku-1 × 1 (10 USD)",
      contentAttributes: {
        catalog_id: "cat-1",
        inboundOrder: {
          note: null,
          items: Array.from({ length: itemCount }, () => ({
            catalogReference: {
              source: "metaCatalog",
              catalogId: "cat-1",
              retailerId: "sku-1",
            },
            product: null,
            quantity: 1,
            itemPrice: 10,
            currency: "USD",
          })),
        },
      },
    }) as never

  test.each([
    [1, "Shopping cart (1 item)"],
    [3, "Shopping cart (3 items)"],
  ])("shows a count instead of the multi-line summary for %i item(s)", (count, expected) => {
    expect(resolveLastMessagePreview(cartMessage(count), t)).toBe(expected)
  })

  test("a message without a stored cart still shows its text", () => {
    expect(
      resolveLastMessagePreview(
        {
          text: "Received order",
          contentAttributes: { catalog_id: "c" },
        } as never,
        t,
      ),
    ).toBe("Received order")
  })
})

describe("resolveLastMessagePreview", () => {
  test("uses the message text when present, even if attachments exist", () => {
    const result = resolveLastMessagePreview(
      { text: "Hello", attachmentCount: 3 } as never,
      t,
    )
    expect(result).toBe("Hello")
  })

  test("falls back to a singular attachment label when count is 1", () => {
    const result = resolveLastMessagePreview(
      { text: "", attachmentCount: 1 } as never,
      t,
    )
    expect(result).toBe("Sent 1 attachment")
  })

  test("falls back to a plural attachment label when count is more than 1", () => {
    const result = resolveLastMessagePreview(
      { text: "", attachmentCount: 2 } as never,
      t,
    )
    expect(result).toBe("Sent 2 attachments")
  })

  test("falls back to attachments.length when attachmentCount is absent", () => {
    const result = resolveLastMessagePreview(
      { text: "", attachments: [{}, {}] } as never,
      t,
    )
    expect(result).toBe("Sent 2 attachments")
  })

  test("renders a single space when there is no text and no attachments", () => {
    const result = resolveLastMessagePreview(
      { text: "", attachmentCount: 0 } as never,
      t,
    )
    expect(result).toBe(" ")
  })

  test("renders a single space when message is undefined", () => {
    const result = resolveLastMessagePreview(undefined, t)
    expect(result).toBe(" ")
  })

  test("a completed call with no duration uses the plain 'Voice call' label, ignoring the stored English text", () => {
    const result = resolveLastMessagePreview(
      callMessage({ status: "completed" }),
      t,
    )
    expect(result).toBe("Voice call")
  })

  test("a completed call WITH a duration uses the localized duration label formatted mm:ss", () => {
    const result = resolveLastMessagePreview(
      callMessage({ status: "completed", durationSeconds: 65 }),
      t,
    )
    expect(result).toBe("Voice call · 1:05")
  })

  test("a completed inbound call under 1 minute pads the seconds", () => {
    const result = resolveLastMessagePreview(
      callMessage({ status: "completed", durationSeconds: 5 }),
      t,
    )
    expect(result).toBe("Voice call · 0:05")
  })

  // The existing "completed WITH a duration" test only
  // exercised the default (inbound, `userInitiated`) direction; the preview
  // must render the same localized duration label for an outbound
  // (`businessInitiated`) completed call too.
  test("an outbound (businessInitiated) completed call WITH a duration uses the same localized duration label", () => {
    const result = resolveLastMessagePreview(
      callMessage({
        status: "completed",
        direction: "businessInitiated",
        durationSeconds: 65,
      }),
      t,
    )
    expect(result).toBe("Voice call · 1:05")
  })

  test.each([
    ["missed", "userInitiated" as const, "Missed voice call"],
    ["unanswered", "businessInitiated" as const, "No answer"],
    ["declined", "rejected" as const, "Declined voice call"],
    ["canceled", "canceled" as const, "Cancelled call"],
  ] as const)("%s call uses the shared activity label key, both directions", (_case, statusOrDirection, expected) => {
    const isDirection =
      statusOrDirection === "userInitiated" ||
      statusOrDirection === "businessInitiated"
    const result = resolveLastMessagePreview(
      callMessage(
        isDirection
          ? { status: "failed", direction: statusOrDirection }
          : { status: statusOrDirection },
      ),
      t,
    )
    expect(result).toBe(expected)
  })

  test("a non-call message keeps today's text fallback unchanged", () => {
    const result = resolveLastMessagePreview(
      { text: "Hi there", contentAttributes: { type: "text" } } as never,
      t,
    )
    expect(result).toBe("Hi there")
  })

  test("a non-call message with no text keeps the attachment fallback unchanged", () => {
    const result = resolveLastMessagePreview(
      {
        text: "",
        attachmentCount: 1,
        contentAttributes: { type: "text" },
      } as never,
      t,
    )
    expect(result).toBe("Sent 1 attachment")
  })
})

describe("resolveLastMessagePreview — a deleted message", () => {
  test("shows the deleted placeholder instead of the unsent text", () => {
    const preview = resolveLastMessagePreview(
      { text: "an unsent secret", deletedAt: new Date() } as never,
      t,
    )

    expect(preview).toBe("The message has been deleted.")
  })

  test("hides the cart summary and the attachment count of a deleted message too", () => {
    const preview = resolveLastMessagePreview(
      { text: null, attachmentCount: 2, deletedAt: new Date() } as never,
      t,
    )

    expect(preview).toBe("The message has been deleted.")
  })

  test("keeps showing a message that was not deleted", () => {
    expect(
      resolveLastMessagePreview(
        { text: "still here", deletedAt: null } as never,
        t,
      ),
    ).toBe("still here")
  })
})

describe("resolveCallPreviewKind", () => {
  test("returns completedInbound for a completed userInitiated call", () => {
    expect(resolveCallPreviewKind(callMessage({ status: "completed" }))).toBe(
      "completedInbound",
    )
  })

  test("returns completedOutbound for a completed businessInitiated call", () => {
    expect(
      resolveCallPreviewKind(
        callMessage({ status: "completed", direction: "businessInitiated" }),
      ),
    ).toBe("completedOutbound")
  })

  test.each([
    ["failed", "userInitiated" as const, "missedVoiceCall"],
    ["failed", "businessInitiated" as const, "unansweredVoiceCall"],
    ["rejected", "userInitiated" as const, "declinedVoiceCall"],
    ["canceled", "businessInitiated" as const, "canceledVoiceCall"],
  ] as const)("returns %s/%s -> %s", (status, direction, expected) => {
    expect(resolveCallPreviewKind(callMessage({ status, direction }))).toBe(
      expected,
    )
  })

  test("returns undefined for a non-call message", () => {
    expect(
      resolveCallPreviewKind({
        text: "Hi",
        contentAttributes: { type: "text" },
      } as never),
    ).toBeUndefined()
  })

  test("returns undefined for an undefined message", () => {
    expect(resolveCallPreviewKind(undefined)).toBeUndefined()
  })
})

describe("resolveLastMessagePreview — conversation routing rows", () => {
  test("localizes a routing divider instead of its stored English fallback", () => {
    const result = resolveLastMessagePreview(
      {
        text: "Another app is now handling this conversation",
        contentAttributes: {
          type: "threadControl",
          event: "standbyReceived",
          ownerRole: "ai_agent",
        },
      } as never,
      t,
      "AhaChat",
    )
    expect(result).toBe("Meta AI is now handling this conversation")
  })

  test("localizes this app's own events without a brand name", () => {
    const result = resolveLastMessagePreview(
      {
        text: "This app took over this conversation",
        contentAttributes: { type: "threadControl", event: "taken" },
      } as never,
      t,
      "AhaChat",
    )
    expect(result).toBe("You took over this conversation")
  })

  test("names who handed over on controlPassed", () => {
    const result = resolveLastMessagePreview(
      {
        text: "Conversation handed to this app",
        contentAttributes: {
          type: "threadControl",
          event: "controlPassed",
          previousOwnerRole: "customer_service",
        },
      } as never,
      t,
      "AhaChat",
    )
    expect(result).toBe(
      "Partner · Customer service handed this conversation back to you",
    )
  })

  test("shows the context card title for a handover context card", () => {
    const result = resolveLastMessagePreview(
      {
        text: null,
        contentAttributes: {
          type: "threadControlContext",
          context: { type: "summary", text: "Wants to change address" },
        },
      } as never,
      t,
      "AhaChat",
    )
    expect(result).toBe("Conversation context")
  })
})

describe("resolveLastMessagePreview channel post share", () => {
  const postMessage = (text: string | null, caption: string | null) =>
    ({
      text,
      contentAttributes: {
        type: "channel_post",
        externalPostId: "p1",
        shareMode: text === null ? "nativeMedia" : "textLink",
        caption,
      },
    }) as never

  test("keeps the sent text for a link share", () => {
    expect(
      resolveLastMessagePreview(postMessage("Look: https://x.y", "Cap"), t),
    ).toBe("Look: https://x.y")
  })

  test("shows the first non-blank caption line for a native media share", () => {
    expect(
      resolveLastMessagePreview(postMessage(null, "\n  \nHello\nWorld"), t),
    ).toBe("Hello")
  })

  test.each([
    [null],
    ["  \n "],
  ])("falls back to a label when the caption is %j", (caption) => {
    expect(resolveLastMessagePreview(postMessage(null, caption), t)).toBe(
      "Sent a post",
    )
  })
})

describe("resolveLastMessagePreview unsupported content", () => {
  // A TikTok GIF or voice message carries no text, media or caption; without
  // this label the conversation list showed a blank line.
  test("names a message the channel sent no content for", () => {
    expect(
      resolveLastMessagePreview(
        {
          text: null,
          contentAttributes: {
            type: "unsupported_content",
            channelContentType: "other",
          },
        } as never,
        t,
      ),
    ).toBe("Sent an unsupported message")
  })
})

describe("resolveLastMessagePreview channel order", () => {
  const orderMessage = {
    text: null,
    contentAttributes: {
      type: "channel_order",
      title: "sp1 description",
      amountText: "$124.00",
    },
  } as never

  test("shows the amount in English", () => {
    expect(resolveLastMessagePreview(orderMessage, t)).toBe("Order: $124.00")
  })

  test("real sample 2 (no name) shows its amount", () => {
    expect(
      resolveLastMessagePreview(
        {
          text: null,
          contentAttributes: { type: "channel_order", amountText: "₫111" },
        } as never,
        t,
      ),
    ).toBe("Order: ₫111")
  })

  test("shows the amount in Vietnamese", () => {
    const tVi = createTranslator({ locale: "vi", messages: viMessages })
    expect(resolveLastMessagePreview(orderMessage, tVi)).toBe(
      "Đơn hàng: $124.00",
    )
  })

  test("an unsent order shows the deleted placeholder, not the amount", () => {
    expect(
      resolveLastMessagePreview(
        {
          text: null,
          deletedAt: new Date(),
          contentAttributes: {
            type: "channel_order",
            title: "t",
            amountText: "$1",
          },
        } as never,
        t,
      ),
    ).toBe("The message has been deleted.")
  })

  test("an unrecognised message shows its own title, else the generic label", () => {
    const unsupported = (title?: string) =>
      ({
        text: null,
        contentAttributes: {
          type: "unsupported_content",
          channelContentType: "fallback",
          ...(title ? { title } : {}),
        },
      }) as never

    expect(resolveLastMessagePreview(unsupported("sp1 description"), t)).toBe(
      "sp1 description",
    )
    expect(resolveLastMessagePreview(unsupported(), t)).toBe(
      "Sent an unsupported message",
    )
  })
})
