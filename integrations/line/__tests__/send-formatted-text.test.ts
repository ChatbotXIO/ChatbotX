import { HttpResponse, http } from "msw"
import { setupServer } from "msw/node"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest"
import {
  sendFlowStep,
  sendMessage,
} from "../src/handlers/message/outgoing-message"

const URL_PUSH = "https://api.line.me/v2/bot/message/push"

const server = setupServer()
beforeAll(() => server.listen({ onUnhandledRequest: "error" }))
afterEach(() => server.resetHandlers())
afterAll(() => server.close())

type PushBody = { messages: Record<string, unknown>[] }
let pushes: PushBody[] = []

beforeEach(() => {
  pushes = []
  server.use(
    http.post(URL_PUSH, async ({ request }) => {
      pushes.push((await request.json()) as PushBody)
      return HttpResponse.json({ sentMessages: [{ id: "id-1" }] })
    }),
  )
})

const ctx = {
  auth: {
    authType: "oauth2",
    clientId: "1",
    clientSecret: "s",
    redirectUrl: "",
    tokens: { accessToken: "tok" },
    metadata: { botUserId: "Ubot", basicId: "@bot" },
  },
} as never
const contact = { id: "c1", sourceId: "U1" }

// Rendered once, "> > *Hi*" becomes ">  *Hi* "; rendered twice it would become
// " *Hi* " (the second pass reads the leftover "> " as a quote again).
const RAW = "> > *Hi*"
const RENDERED_ONCE = ">  *Hi* "

/** Every string the sent messages carry, so a flex bubble is searched too. */
const allStrings = (value: unknown): string[] => {
  if (typeof value === "string") {
    return [value]
  }
  if (Array.isArray(value)) {
    return value.flatMap(allStrings)
  }
  return value && typeof value === "object"
    ? Object.values(value).flatMap(allStrings)
    : []
}

const flowStep = (step: object, quickReplies?: object[]) =>
  sendFlowStep({
    ctx,
    data: { contact, flowId: "100", step: { id: "s", ...step }, quickReplies },
  } as never)

describe("line outgoing text goes through the formatter once", () => {
  test("flow text", async () => {
    await flowStep({ stepType: "sendText", text: RAW, buttons: [] })

    expect(pushes).toHaveLength(1)
    expect(pushes[0]?.messages).toEqual([{ type: "text", text: RENDERED_ONCE }])
  })

  test("flow text with buttons: the flex body and alt text are rendered, button labels are not", async () => {
    await flowStep({
      stepType: "sendText",
      text: RAW,
      buttons: [
        {
          id: "b1",
          label: "*Go* `now`",
          buttonType: "openWebsite",
          beforeStep: { url: "https://example.com/a_b_c" },
        },
      ],
    })

    expect(pushes).toHaveLength(1)
    const strings = allStrings(pushes[0]?.messages)
    expect(strings.filter((s) => s === RENDERED_ONCE).length).toBeGreaterThan(0)
    expect(strings).not.toContain(RAW)
    expect(strings).toContain("*Go* `now`")
  })

  test("flow text with quick replies: the text is rendered, quick reply labels are not", async () => {
    await flowStep({ stepType: "sendText", text: RAW, buttons: [] }, [
      { id: "q", label: "*Yes*", buttonType: "postback", postback: "pb" },
    ])

    const [message] = pushes[0]?.messages ?? []
    expect(message?.text).toBe(RENDERED_ONCE)
    expect(allStrings(message?.quickReply)).toContain("*Yes*")
  })

  test("quick reply step", async () => {
    await flowStep({
      stepType: "sendQuickReply",
      message: RAW,
      buttons: [{ id: "q", label: "*A*", buttonType: "sendMessage" }],
    })

    const [message] = pushes[0]?.messages ?? []
    expect(message?.text).toBe(RENDERED_ONCE)
    expect(allStrings(message?.quickReply)).toContain("*A*")
  })

  test("inbox agent reply", async () => {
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

    expect(pushes[0]?.messages).toEqual([{ type: "text", text: RENDERED_ONCE }])
  })

  test("a file link is sent as typed, never rendered", async () => {
    const url = "https://example.com/_a_/b_c_.pdf"
    await flowStep({ stepType: "sendFile", url, buttons: [] })

    expect(pushes[0]?.messages).toEqual([{ type: "text", text: url }])
  })

  test("text that is over 5000 units once rendered is split before rendering", async () => {
    // 4999 plain units, then a bold word: padding must not push a marker
    // across the split.
    const raw = `${"a".repeat(4999)} *bold*`
    await flowStep({ stepType: "sendText", text: raw, buttons: [] })

    const sent = (pushes[0]?.messages ?? []).map((m) => m.text as string)
    expect(sent.join("")).toBe(`${"a".repeat(4999)}  *bold* `)
    expect(sent.every((text) => text.length <= 5000)).toBe(true)
  })

  test.each([
    4993, 4992,
  ])("text over 5000 units never splits a padded marker (%i plain units first)", async (count) => {
    const raw = `${"a".repeat(count)} *bold*`
    await flowStep({ stepType: "sendText", text: raw, buttons: [] })

    const sent = (pushes[0]?.messages ?? []).map((m) => m.text as string)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toBe(" *bold* ")
    expect(sent.every((text) => text.trim() !== "")).toBe(true)
    expect(sent.join("")).toBe(`${"a".repeat(count)}  *bold* `)
  })

  test("a long text splits at whitespace outside every formatted span", async () => {
    const raw = `${"a".repeat(4986)} *bold words*`
    await flowStep({ stepType: "sendText", text: raw, buttons: [] })

    const sent = (pushes[0]?.messages ?? []).map((m) => m.text as string)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toBe(" *bold words* ")
    expect(sent.every((text) => text.length <= 5000)).toBe(true)
  })

  test("a cut never moves an inline quote marker to the start of a message", async () => {
    const raw = `${"a".repeat(4939)}${" *b*".repeat(10)} > 10`
    await flowStep({ stepType: "sendText", text: raw, buttons: [] })

    const sent = (pushes[0]?.messages ?? []).map((m) => m.text as string)
    expect(sent.length).toBeGreaterThan(1)
    expect(sent.at(-1)).toContain("> 10")
    expect(sent.some((text) => text.trimStart().startsWith("> "))).toBe(false)
    expect(sent.join("")).toContain("> 10")
  })

  test("a cut at a line break near the limit is preferred over one mid-line", async () => {
    const raw = `${"a ".repeat(2450)}\n> quoted\n${"b ".repeat(300)}`
    await flowStep({ stepType: "sendText", text: raw, buttons: [] })

    const sent = (pushes[0]?.messages ?? []).map((m) => m.text as string)
    expect(sent[0]).toBe(`${"a ".repeat(2450)}\nquoted\n`)
  })

  test("an early line break does not make the first message short", async () => {
    const raw = `Hello\n${"b ".repeat(3000)}`
    await flowStep({ stepType: "sendText", text: raw, buttons: [] })

    const sent = (pushes[0]?.messages ?? []).map((m) => m.text as string)
    expect(sent).toHaveLength(2)
    expect(sent[0]?.length).toBeGreaterThan(4800)
    expect(sent.join("")).toBe(raw)
  })

  test("a long plain text splits at a word boundary and keeps every word", async () => {
    const raw = Array.from({ length: 1500 }, (_, i) => `w${i}`).join(" ")
    await flowStep({ stepType: "sendText", text: raw, buttons: [] })

    const sent = (pushes[0]?.messages ?? []).map((m) => m.text as string)
    expect(sent.length).toBeGreaterThan(1)
    expect(sent.every((text) => text.length <= 5000)).toBe(true)
    expect(sent.join("")).toBe(raw)
  })

  test("a styled span longer than a message is sent without its markers", async () => {
    const raw = `*${"b".repeat(6000)}*`
    await flowStep({ stepType: "sendText", text: raw, buttons: [] })

    const sent = (pushes[0]?.messages ?? []).map((m) => m.text as string)
    expect(sent).toEqual(["b".repeat(5000), "b".repeat(1000)])
  })

  test("a span that only fits unpadded is not left with half a pair", async () => {
    const raw = `*${"a".repeat(4998)}*`
    await flowStep({ stepType: "sendText", text: raw, buttons: [] })

    const sent = (pushes[0]?.messages ?? []).map((m) => m.text as string)
    expect(sent).toEqual(["a".repeat(4998)])
  })

  test("a formatted split keeps a combining mark on its space", async () => {
    const raw = `*a* ${"a".repeat(4900)} \u0301${"b".repeat(200)}`
    await flowStep({ stepType: "sendText", text: raw, buttons: [] })

    const sent = (pushes[0]?.messages ?? []).map((m) => m.text as string)
    expect(sent.length).toBeGreaterThan(1)
    expect(sent.every((text) => !text.startsWith("\u0301"))).toBe(true)
  })

  test("plain text is sent byte for byte", async () => {
    const plain =
      "Hello {{first_name}} https://example.com/a_b_c snake_case\r\n"
    await flowStep({ stepType: "sendText", text: plain, buttons: [] })

    expect(pushes[0]?.messages).toEqual([{ type: "text", text: plain }])
  })
})
