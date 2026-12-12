import { DeliveryAcceptance, deliveryAcceptanceOf } from "@chatbotx.io/sdk"
import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import { DEFAULT_API_VERSION } from "../src/constants"
import { sendPrivateReply } from "../src/handlers/comment/outgoing-private-reply"
import type { MessengerAuthValue } from "../src/schema"

const PAGE_ID = "page-1"
const ENDPOINT = `https://graph.facebook.com/${DEFAULT_API_VERSION}/${PAGE_ID}/messages`

const auth = {
  tokens: { accessToken: "PAGE_TOKEN" },
  metadata: { pageId: PAGE_ID },
} as unknown as MessengerAuthValue

const run = (withImage: boolean) =>
  sendPrivateReply({
    ctx: { auth },
    data: {
      message: {
        contentType: "text",
        text: "hello",
        attachments: withImage
          ? [{ fileType: "image", url: "https://x.com/a.jpg" }]
          : [],
        contentAttributes: { replyToCommentId: "comment-1" },
      },
    },
  } as unknown as Parameters<typeof sendPrivateReply>[0])

const graphFailure = (status: number, code: number) =>
  HttpResponse.json(
    { error: { message: "rejected", type: "OAuthException", code } },
    { status },
  )

/** Answers the calls in order; the last answer repeats. */
const answerInOrder = (answers: (() => Response)[]) => {
  let call = 0
  server.use(
    http.post(ENDPOINT, () => {
      const answer = answers[Math.min(call, answers.length - 1)]
      call += 1
      return answer()
    }),
  )
}

const accepted = () => HttpResponse.json({ message_id: "m_1" })

describe("messenger sendPrivateReply delivery error", () => {
  test("a Graph rejection of the first call proves nothing was accepted", async () => {
    answerInOrder([() => graphFailure(400, 100)])
    const error = await run(false).catch((e: unknown) => e)
    expect(deliveryAcceptanceOf(error)).toBe(DeliveryAcceptance.none)
  })

  test("a rejection after an accepted part is partial with the local count", async () => {
    answerInOrder([accepted, () => graphFailure(400, 100)])
    const error = await run(true).catch((e: unknown) => e)
    expect(deliveryAcceptanceOf(error)).toBe(DeliveryAcceptance.partial)
    expect(error).toMatchObject({ acceptedCount: 1 })
  })

  test.each([
    ["a 5xx", 500, 100],
    ["Graph's unknown-outcome code 2", 400, 2],
  ])("%s on the first call is unknown", async (_name, status, code) => {
    answerInOrder([() => graphFailure(status, code)])
    const error = await run(false).catch((e: unknown) => e)
    expect(deliveryAcceptanceOf(error)).toBe(DeliveryAcceptance.unknown)
  })

  test("a dropped connection is unknown", async () => {
    answerInOrder([() => HttpResponse.error()])
    const error = await run(false).catch((e: unknown) => e)
    expect(deliveryAcceptanceOf(error)).toBe(DeliveryAcceptance.unknown)
  })

  test("a missing comment id is rejected before any call", async () => {
    const error = await sendPrivateReply({
      ctx: { auth },
      data: { message: { contentType: "text", text: "x" } },
    } as unknown as Parameters<typeof sendPrivateReply>[0]).catch(
      (e: unknown) => e,
    )
    expect(deliveryAcceptanceOf(error)).toBe(DeliveryAcceptance.none)
  })
})
