import { HttpResponse, http, server } from "@chatbotx.io/vitest-config/msw"
import { describe, expect, test } from "vitest"
import { sendPrivateReply } from "../src/apis/comment"
import { sendMessage } from "../src/apis/message"
import { API_URL, DEFAULT_API_VERSION } from "../src/constants"
import type { InstagramAuthValue } from "../src/schema"

const auth: InstagramAuthValue = {
  tokens: { accessToken: "IG_TOKEN" },
  metadata: {
    igId: "ig-business-account-id",
    igName: "ig-name",
    pageId: "facebook-page-id",
    version: DEFAULT_API_VERSION,
  },
} as InstagramAuthValue

// Rendered once, "> > a" becomes "> a"; rendered twice it would become "a".
const RAW = "> > *Hi* `{{first_name}}`"
const RENDERED_ONCE = "> *Hi* {{first_name}}"

const captureBody = (url: string) => {
  const captured: { body?: unknown } = {}
  server.use(
    http.post(
      `${API_URL}/${DEFAULT_API_VERSION}/${url}`,
      async ({ request }) => {
        captured.body = await request.json()
        return HttpResponse.json({ recipient_id: "recipient-1" })
      },
    ),
  )
  return captured
}

describe("instagram via Facebook Login formats outgoing text", () => {
  test("a direct message", async () => {
    const captured = captureBody("me/messages")

    await sendMessage(auth, {
      recipient: { id: "igsid-1" },
      message: { text: RAW },
    })

    expect(captured.body).toMatchObject({ message: { text: RENDERED_ONCE } })
  })

  test("the body of a button template, not the button titles", async () => {
    const captured = captureBody("me/messages")

    await sendMessage(auth, {
      recipient: { id: "igsid-1" },
      message: {
        attachment: {
          type: "template",
          payload: {
            template_type: "button",
            text: RAW,
            buttons: [{ type: "postback", title: "*Go* `now`", payload: "p" }],
          },
        },
      },
    })

    expect(captured.body).toMatchObject({
      message: {
        attachment: {
          payload: {
            text: RENDERED_ONCE,
            buttons: [{ title: "*Go* `now`" }],
          },
        },
      },
    })
  })

  test("a comment private reply", async () => {
    const captured = captureBody("facebook-page-id/messages")

    await sendPrivateReply(auth, "comment-1", RAW)

    expect(captured.body).toMatchObject({ message: { text: RENDERED_ONCE } })
  })

  test("a typing indicator has no message to render", async () => {
    const captured = captureBody("me/messages")
    const payload = {
      recipient: { id: "igsid-1" },
      sender_action: "typing_on" as const,
    }

    await sendMessage(auth, payload)

    expect(captured.body).toEqual(payload)
  })
})
