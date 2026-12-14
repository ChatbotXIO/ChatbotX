import { DeliveryAcceptance, deliveryAcceptanceOf } from "@chatbotx.io/sdk"
import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import { sendPrivateReply } from "../src/handlers/comment/outgoing-private-reply"
import type { InstagramAuthValue } from "../src/schema"

const auth = {
  tokens: { accessToken: "IG_TOKEN" },
  metadata: { igId: "ig-1", igName: "ig", pageId: "page-1" },
} as unknown as InstagramAuthValue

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
  } as unknown as Parameters<typeof sendPrivateReply>[0]).catch(
    (error: unknown) => error,
  )

const answerInOrder = (answers: (() => Response)[]) => {
  let call = 0
  server.use(
    http.post("https://graph.*/*/messages", () => {
      const answer = answers[Math.min(call, answers.length - 1)]
      call += 1
      return answer()
    }),
  )
}

const accepted = () => HttpResponse.json({ message_id: "m_1" })
const graphFailure = (status: number, code: number) =>
  HttpResponse.json(
    { error: { message: "rejected", type: "OAuthException", code } },
    { status },
  )

describe("sendPrivateReply delivery error", () => {
  test("a Graph rejection of the first call proves nothing was accepted", async () => {
    answerInOrder([() => graphFailure(400, 100)])
    expect(deliveryAcceptanceOf(await run(false))).toBe(DeliveryAcceptance.none)
  })

  test("a rejection after an accepted part is partial with the local count", async () => {
    answerInOrder([accepted, () => graphFailure(400, 100)])
    const error = await run(true)
    expect(deliveryAcceptanceOf(error)).toBe(DeliveryAcceptance.partial)
    expect(error).toMatchObject({ acceptedCount: 1 })
  })

  test("a 5xx is unknown", async () => {
    answerInOrder([() => graphFailure(500, 100)])
    expect(deliveryAcceptanceOf(await run(false))).toBe(
      DeliveryAcceptance.unknown,
    )
  })
})
