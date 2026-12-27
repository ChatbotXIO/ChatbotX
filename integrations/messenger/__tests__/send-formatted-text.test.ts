import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockPost } = vi.hoisted(() => ({ mockPost: vi.fn() }))

vi.mock("../src/lib/http-client", () => ({
  facebookGraphClient: {
    post: mockPost,
    postWithHeaders: async (...args: unknown[]) => ({
      data: await mockPost(...args),
      headers: new Headers(),
    }),
  },
}))

vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

const { sendFlowStep, sendMessage } = await import(
  "../src/handlers/message/outgoing-message"
)
const { sendMessage: sendMessageApi } = await import("../src/apis/message")
const { sendPrivateReply } = await import("../src/apis/comment")

const auth = {
  tokens: { accessToken: "tok" },
  version: "v20.0",
  metadata: { pageId: "page-1" },
}
const ctx = { auth, integrationDetail: { personaId: undefined } } as never
const contact = { id: "contact-1", sourceId: "psid-1" } as never

// Rendered once, "> > a" becomes "> a"; rendered twice it would become "a".
const RAW = "> > *Hi* `{{first_name}}`"
const RENDERED_ONCE = "> *Hi* {{first_name}}"

const sentMessages = () =>
  mockPost.mock.calls.map(([, options]) => options.json.message)

const flowStep = (step: object, quickReplies?: object[]) =>
  sendFlowStep({
    ctx,
    data: {
      contact,
      flowId: "flow-1",
      step: { id: "step-1", nodeId: "node-1", ...step },
      quickReplies,
    },
  } as never)

describe("messenger outgoing text goes through the formatter once", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPost.mockResolvedValue({ recipient_id: "psid-1", message_id: "m_1" })
  })

  test("flow text", async () => {
    await flowStep({ stepType: "sendText", text: RAW, buttons: [] })

    expect(mockPost).toHaveBeenCalledTimes(1)
    expect(sentMessages()[0].text).toBe(RENDERED_ONCE)
  })

  test("flow text with buttons: the template body is rendered, button titles are not", async () => {
    await flowStep({
      stepType: "sendText",
      text: RAW,
      buttons: [
        {
          id: "b1",
          label: "*Go* `now`",
          buttonType: "openWebsite",
          beforeStep: { url: "https://example.com/a_b_c/d_e" },
        },
      ],
    })

    expect(mockPost).toHaveBeenCalledTimes(1)
    const { payload } = sentMessages()[0].attachment
    expect(payload.template_type).toBe("button")
    expect(payload.text).toBe(RENDERED_ONCE)
    expect(payload.buttons[0].title).toBe("*Go* `now`")
    expect(payload.buttons[0].url).toContain("https://example.com/a_b_c/d_e")
  })

  test("flow text with quick replies: the text is rendered, quick reply titles are not", async () => {
    await flowStep({ stepType: "sendText", text: RAW, buttons: [] }, [
      {
        id: "q1",
        label: "*Yes* `please`",
        buttonType: "postback",
        postback: "flow-1::q1",
      },
    ])

    const [message] = sentMessages()
    expect(message.text).toBe(RENDERED_ONCE)
    expect(message.quick_replies[0].title).toBe("*Yes* `please`")
  })

  test("quick reply step", async () => {
    await flowStep({
      stepType: "sendQuickReply",
      message: RAW,
      buttons: [{ id: "q1", label: "*A*", buttonType: "sendMessage" }],
    })

    const [message] = sentMessages()
    expect(message.text).toBe(RENDERED_ONCE)
    expect(message.quick_replies[0].title).toBe("*A*")
  })

  test("inbox agent reply, with a button template body", async () => {
    await sendMessage({
      ctx,
      data: {
        contact,
        message: {
          id: "msg-1",
          contentType: "text",
          text: RAW,
          attachments: [],
          contentAttributes: {
            type: "template",
            payload: {
              templateType: "button",
              buttons: [
                {
                  id: "b1",
                  label: "*Open*",
                  buttonType: "url",
                  url: "https://example.com",
                },
              ],
            },
          },
        },
      },
    } as never)

    expect(mockPost).toHaveBeenCalledTimes(1)
    const { payload } = sentMessages()[0].attachment
    expect(payload.text).toBe(RENDERED_ONCE)
    expect(payload.buttons[0].title).toBe("*Open*")
  })

  test("inbox agent reply, plain text", async () => {
    await sendMessage({
      ctx,
      data: {
        contact,
        message: {
          id: "msg-1",
          contentType: "text",
          text: RAW,
          attachments: [],
        },
      },
    } as never)

    expect(sentMessages()[0].text).toBe(RENDERED_ONCE)
  })

  test("comment private reply", async () => {
    await sendPrivateReply(auth as never, "comment-1", RAW)

    expect(mockPost.mock.calls[0][1].json.message.text).toBe(RENDERED_ONCE)
  })

  test("plain text is sent byte for byte", async () => {
    const plain =
      "Hello {{first_name}} https://example.com/a_b_c/d_e snake_case\r\n"
    await flowStep({ stepType: "sendText", text: plain, buttons: [] })

    expect(sentMessages()[0].text).toBe(plain)
  })

  test("a typing indicator has no message to render", async () => {
    const payload = { recipient: { id: "psid-1" }, sender_action: "typing_on" }
    await sendMessageApi(auth as never, payload as never)

    expect(mockPost.mock.calls[0][1].json).toEqual(payload)
  })
})
