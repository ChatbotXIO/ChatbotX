import { DeliveryAcceptance, deliveryAcceptanceOf } from "@chatbotx.io/sdk"
import { describe, expect, test, vi } from "vitest"

const post = vi.fn()
vi.mock("../src/lib/http-client", () => ({
  createTiktokBusinessClient: () => ({ post }),
}))

const { sendPrivateReply } = await import(
  "../src/handlers/comment/outgoing-private-reply"
)

const ctx = {
  auth: {
    tokens: { accessToken: "token" },
    metadata: { openId: "business-1" },
  },
} as never

const run = () =>
  sendPrivateReply({
    ctx,
    data: {
      message: { text: "hi", contentAttributes: { replyToCommentId: "c-1" } },
    },
  } as never).catch((error: unknown) => error)

describe("tiktok sendPrivateReply delivery error", () => {
  test("a Business API refusal is still unknown: no official table documents any code as nothing-sent", async () => {
    post.mockResolvedValueOnce({ code: 40_002, message: "bad", data: null })
    expect(deliveryAcceptanceOf(await run())).toBe(DeliveryAcceptance.unknown)
  })

  test("a 5xxxx system error leaves the outcome unknown", async () => {
    post.mockResolvedValueOnce({ code: 51_065, message: "system", data: null })
    expect(deliveryAcceptanceOf(await run())).toBe(DeliveryAcceptance.unknown)
  })

  test("a transport failure leaves the outcome unknown", async () => {
    post.mockRejectedValueOnce(new Error("socket hang up"))
    expect(deliveryAcceptanceOf(await run())).toBe(DeliveryAcceptance.unknown)
  })

  test("the local text-length guard is none and makes no call", async () => {
    post.mockClear()
    const error = await sendPrivateReply({
      ctx,
      data: {
        message: {
          text: "x".repeat(6001),
          contentAttributes: { replyToCommentId: "c-1" },
        },
      },
    } as never).catch((e: unknown) => e)
    expect(deliveryAcceptanceOf(error)).toBe(DeliveryAcceptance.none)
    expect(post).not.toHaveBeenCalled()
  })

  test("a missing permission is rejected before any call", async () => {
    post.mockClear()
    const error = await sendPrivateReply({
      ctx: { auth: { tokens: {}, metadata: {} } },
      data: { message: { text: "hi" } },
    } as never).catch((e: unknown) => e)
    expect(deliveryAcceptanceOf(error)).toBe(DeliveryAcceptance.none)
    expect(post).not.toHaveBeenCalled()
  })
})
