import { ChannelError, ChannelErrorCategory } from "@chatbotx.io/sdk"
import { describe, expect, it } from "vitest"
import { ThreadType, ZaloApiError } from "zca-js"
import { normalizeZaloPhoneNumber } from "../src/actions"
import { pickProfile } from "../src/handlers/contact"
import { splitText } from "../src/handlers/message/outgoing-message"
import {
  isZaloPersonalSessionError,
  toZaloPersonalChannelError,
  toZaloPersonalLoginError,
} from "../src/lib/error-mapper"
import { buildFileName } from "../src/lib/outgoing-media"
import {
  buildZaloPersonalAuth,
  readZaloPersonalSession,
} from "../src/lib/session"
import {
  toZaloHistoryPage,
  toZaloPersonalPayload,
} from "../src/runtime/payload"

const UNSAFE_PATH_CHARACTERS = /[/<>]/

const session = {
  cookie: [{ key: "zpw_sek", value: "secret", domain: "chat.zalo.me" }],
  imei: "imei-1",
  userAgent: "Mozilla/5.0",
  language: "vi",
}

describe("session encryption", () => {
  it("round-trips and never stores the cookie in clear", async () => {
    const auth = await buildZaloPersonalAuth("uid-1", session)
    expect(JSON.stringify(auth)).not.toContain("secret")
    expect(await readZaloPersonalSession(auth)).toEqual(session)
  })

  it("refuses a session moved onto another account", async () => {
    const auth = await buildZaloPersonalAuth("uid-1", session)
    await expect(
      readZaloPersonalSession({ ...auth, zaloUserId: "uid-2" }),
    ).rejects.toThrow()
  })
})

describe("normalizeZaloPhoneNumber", () => {
  it.each([
    ["0912 345 678", "84912345678"],
    ["+84 912-345-678", "84912345678"],
    ["84912345678", "84912345678"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeZaloPhoneNumber(input)).toBe(expected)
  })

  it.each(["", "abc", "123", "1".repeat(20)])("rejects %j", (input) => {
    expect(normalizeZaloPhoneNumber(input)).toBeNull()
  })
})

describe("splitText", () => {
  it("keeps short text whole", () => {
    expect(splitText("  xin chào  ")).toEqual(["xin chào"])
  })

  it("returns nothing for blank text", () => {
    expect(splitText("   ")).toEqual([])
  })

  it("splits long text at word breaks and loses nothing", () => {
    const text = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ")
    const chunks = splitText(text, 100)
    expect(chunks.every((chunk) => chunk.length <= 100)).toBe(true)
    expect(chunks.join(" ")).toBe(text)
  })

  it("cuts a long unbroken string hard", () => {
    const chunks = splitText("x".repeat(250), 100)
    expect(chunks.map((chunk) => chunk.length)).toEqual([100, 100, 50])
  })
})

describe("buildFileName", () => {
  it("keeps the link's name and extension", () => {
    expect(
      buildFileName({
        url: "https://cdn.example.com/files/bao%20gia.pdf",
        contentType: "application/pdf",
        kind: "file",
      }),
    ).toBe("bao gia.pdf")
  })

  it("gives a photo an image extension so Zalo shows it as a photo", () => {
    expect(
      buildFileName({
        url: "https://cdn.example.com/render?id=1",
        contentType: "image/png",
        kind: "image",
      }),
    ).toBe("render.png")
  })

  it("strips characters Zalo cannot store", () => {
    expect(
      buildFileName({
        url: "https://cdn.example.com/a%2F..%2Fb%3C%3E.jpg",
        contentType: "image/jpeg",
        kind: "image",
      }),
    ).not.toMatch(UNSAFE_PATH_CHARACTERS)
  })
})

describe("error mapping", () => {
  it("treats a refused login as a dead session", () => {
    const error = toZaloPersonalLoginError(
      new ZaloApiError("Đăng nhập thất bại"),
    )
    expect(error.category).toBe(ChannelErrorCategory.AUTH_FAILED)
    expect(isZaloPersonalSessionError(error)).toBe(true)
  })

  it("retries a login that never reached Zalo", () => {
    const error = toZaloPersonalLoginError(
      Object.assign(new TypeError("fetch failed"), {
        cause: { code: "ECONNRESET" },
      }),
    )
    expect(error.category).toBe(ChannelErrorCategory.NETWORK_ERROR)
    expect(isZaloPersonalSessionError(error)).toBe(false)
  })

  it.each([
    new ZaloApiError("Failed to fetch login info: Bad Gateway"),
    new SyntaxError("Unexpected token < in JSON at position 0"),
  ])("retries a login Zalo failed to answer (%s)", (cause) => {
    const error = toZaloPersonalLoginError(cause)
    expect(error.category).toBe(ChannelErrorCategory.NETWORK_ERROR)
    expect(isZaloPersonalSessionError(error)).toBe(false)
  })

  it.each([
    ["Bạn gửi quá nhiều tin nhắn", ChannelErrorCategory.RATE_LIMITED],
    ["Người dùng đã chặn tin nhắn", ChannelErrorCategory.USER_BLOCKED],
    ["Tài khoản không tồn tại", ChannelErrorCategory.INVALID_RECIPIENT],
    ["Something odd", ChannelErrorCategory.UNKNOWN],
  ])("maps %j", (message, category) => {
    expect(
      toZaloPersonalChannelError(new ZaloApiError(message, 1)).category,
    ).toBe(category)
  })

  it("passes a ChannelError through", () => {
    const original = new ChannelError("x", ChannelErrorCategory.PAYLOAD_INVALID)
    expect(toZaloPersonalChannelError(original)).toBe(original)
  })
})

describe("pickProfile", () => {
  it("reads both key shapes", () => {
    expect(pickProfile({ u_0: { displayName: "A" } }, "u")).toEqual({
      displayName: "A",
    })
    expect(pickProfile({ u: { displayName: "B" } }, "u")).toEqual({
      displayName: "B",
    })
    expect(pickProfile(undefined, "u")).toBeUndefined()
  })
})

describe("toZaloPersonalPayload", () => {
  const userMessage = (overrides: Record<string, unknown>) =>
    ({
      type: ThreadType.User,
      threadId: "contact",
      isSelf: false,
      data: {
        msgId: "123",
        cliMsgId: "456",
        dName: "Lan",
        ts: "1700000000000",
        msgType: "webchat",
        content: "hi",
      },
      ...overrides,
    }) as never

  it("keeps a 1:1 message", () => {
    expect(toZaloPersonalPayload(userMessage({}), "owner")).toEqual({
      kind: "message",
      msgId: "123",
      cliMsgId: "456",
      threadId: "contact",
      fromSelf: false,
      senderName: "Lan",
      ts: 1_700_000_000_000,
      msgType: "webchat",
      content: "hi",
    })
  })

  it("drops group messages and the owner's own cloud notes", () => {
    expect(
      toZaloPersonalPayload(userMessage({ type: ThreadType.Group }), "owner"),
    ).toBeNull()
    expect(
      toZaloPersonalPayload(userMessage({ threadId: "owner" }), "owner"),
    ).toBeNull()
  })
})

describe("toZaloHistoryPage", () => {
  const oldMessage = (
    msgId: string,
    ts: string,
    overrides: Record<string, unknown> = {},
  ) =>
    ({
      type: ThreadType.User,
      threadId: "contact",
      isSelf: false,
      data: { msgId, ts, msgType: "webchat", content: "hi" },
      ...overrides,
    }) as never

  it("keeps the 1:1 messages and points the cursor at the oldest one", () => {
    const page = toZaloHistoryPage(
      [
        oldMessage("3", "1700000003000"),
        oldMessage("1", "1700000001000", { type: ThreadType.Group }),
        oldMessage("2", "1700000002000"),
      ],
      "owner",
    )
    expect(page.messages.map((message) => message.msgId)).toEqual(["3", "2"])
    expect(page.rawCount).toBe(3)
    // A dropped group message still moves the cursor back.
    expect(page.oldest).toEqual({ msgId: "1", ts: 1_700_000_001_000 })
  })

  it("has no cursor for an empty answer", () => {
    expect(toZaloHistoryPage([], "owner")).toEqual({
      messages: [],
      rawCount: 0,
      oldest: null,
    })
  })
})
