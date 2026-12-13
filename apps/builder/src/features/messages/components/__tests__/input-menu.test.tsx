// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { InputMenu } from "../input-menu"

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))

vi.mock("@/features/flows/components/select-flow-dialog", () => ({
  SelectFlowDialog: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="flow-dialog">{children}</div>
  ),
}))
vi.mock("@/features/saved-replies/saved-reply-manage", () => ({
  default: () => null,
}))
vi.mock("../emoji-picker", () => ({ default: () => null }))
vi.mock("../send-products-trigger", () => ({
  SendProductsDialogTrigger: (props: {
    channel: string
    inboxId: string
    bypassThreadControlLock?: boolean
  }) => (
    <button
      data-bypass={String(props.bypassThreadControlLock)}
      data-channel={props.channel}
      data-inbox={props.inboxId}
      data-testid="send-products"
      type="button"
    />
  ),
}))

vi.mock("../send-channel-post-trigger", () => ({
  SendChannelPostDialogTrigger: (props: {
    inboxId: string
    bypassThreadControlLock?: boolean
  }) => (
    <button
      data-bypass={String(props.bypassThreadControlLock)}
      data-inbox={props.inboxId}
      data-testid="send-channel-post"
      type="button"
    />
  ),
}))

vi.mock("../create-appointment-trigger", () => ({
  CreateAppointmentDialogTrigger: (props: {
    inboxId: string
    bypassThreadControlLock?: boolean
  }) => (
    <button
      data-bypass={String(props.bypassThreadControlLock)}
      data-inbox={props.inboxId}
      data-testid="create-appointment"
      type="button"
    />
  ),
}))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (
  props: Omit<Parameters<typeof InputMenu>[0], "onSelectSavedReply">,
) =>
  act(() => root.render(<InputMenu onSelectSavedReply={vi.fn()} {...props} />))
const sendProducts = () =>
  container.querySelector<HTMLElement>('[data-testid="send-products"]')

describe("InputMenu — send products", () => {
  test("is offered on a channel whose policy has product messages, for the inbox it sends through", () => {
    render({
      setContent: vi.fn(),
      contactInbox: { channel: "whatsapp", inboxId: "inbox-7" },
      bypassThreadControlLock: true,
    })

    expect(sendProducts()?.dataset).toMatchObject({
      channel: "whatsapp",
      inbox: "inbox-7",
      bypass: "true",
    })
  })

  test.each([
    "messenger",
    "instagram",
    "telegram",
    "omnichannel",
    "not-a-channel",
  ])("is not offered on %s", (channel) => {
    render({
      setContent: vi.fn(),
      contactInbox: { channel, inboxId: "inbox-1" },
    })

    expect(sendProducts()).toBeNull()
  })

  test("is not offered before the conversation's inbox is known", () => {
    render({ setContent: vi.fn() })

    expect(sendProducts()).toBeNull()
  })

  test("is not offered on a comment thread, whether or not its post loaded, like the flow button", () => {
    render({
      setContent: vi.fn(),
      sourceId: "post-1",
      contactInbox: { channel: "whatsapp", inboxId: "inbox-1" },
    })

    expect(sendProducts()).toBeNull()
    expect(container.querySelector('[data-testid="flow-dialog"]')).toBeNull()
  })

  test("is offered on a direct and an email conversation", () => {
    for (const sourceId of [null, "email:thread-1"]) {
      render({
        setContent: vi.fn(),
        sourceId,
        contactInbox: { channel: "whatsapp", inboxId: "inbox-1" },
      })
      expect(sendProducts()).not.toBeNull()
    }
  })

  test("keeps the flow button next to it", () => {
    render({
      setContent: vi.fn(),
      contactInbox: { channel: "whatsapp", inboxId: "inbox-1" },
    })

    expect(
      container.querySelector('[data-testid="flow-dialog"]'),
    ).not.toBeNull()
  })
})

describe("InputMenu — create appointment", () => {
  const createAppointment = () =>
    container.querySelector<HTMLElement>('[data-testid="create-appointment"]')

  test("is offered on a channel that sends text with buttons, for the inbox it sends through", () => {
    render({
      setContent: vi.fn(),
      contactInbox: { channel: "telegram", inboxId: "inbox-3" },
      bypassThreadControlLock: false,
    })

    expect(createAppointment()?.dataset).toMatchObject({
      inbox: "inbox-3",
      bypass: "false",
    })
  })

  // Zalo OA sends the link in a URL button; Zalo personal writes it into the
  // text (`linkButtonsInText`).
  test.each([
    "messenger",
    "whatsapp",
    "zalo",
    "zaloPersonal",
  ])("is offered on %s", (channel) => {
    render({
      setContent: vi.fn(),
      contactInbox: { channel, inboxId: "inbox-1" },
    })

    expect(createAppointment()).not.toBeNull()
  })

  // The link sits in a URL button; these channels would drop it.
  test.each([
    "smtp",
    "threads",
    "not-a-channel",
  ])("is not offered on %s", (channel) => {
    render({
      setContent: vi.fn(),
      contactInbox: { channel, inboxId: "inbox-1" },
    })

    expect(createAppointment()).toBeNull()
  })

  test("is not offered before the conversation's inbox is known", () => {
    render({ setContent: vi.fn() })

    expect(createAppointment()).toBeNull()
  })

  test("is not offered on a comment thread, whether or not its post loaded", () => {
    render({
      setContent: vi.fn(),
      sourceId: "post-1",
      contactInbox: { channel: "messenger", inboxId: "inbox-1" },
    })

    expect(createAppointment()).toBeNull()
  })
})

describe("InputMenu — send a post", () => {
  const sendPost = () =>
    container.querySelector<HTMLElement>('[data-testid="send-channel-post"]')

  test.each([
    "instagram",
    "messenger",
  ])("is offered on %s, for the inbox it sends through", (channel) => {
    render({
      setContent: vi.fn(),
      contactInbox: { channel, inboxId: "inbox-5" },
      bypassThreadControlLock: true,
    })

    expect(sendPost()?.dataset).toMatchObject({
      inbox: "inbox-5",
      bypass: "true",
    })
  })

  test.each([
    "whatsapp",
    "telegram",
    "threads",
    "tiktok",
    "smtp",
    "omnichannel",
    "not-a-channel",
  ])("is not offered on %s", (channel) => {
    render({
      setContent: vi.fn(),
      contactInbox: { channel, inboxId: "inbox-1" },
    })

    expect(sendPost()).toBeNull()
  })

  test("is not offered before the conversation's inbox is known", () => {
    render({ setContent: vi.fn() })

    expect(sendPost()).toBeNull()
  })

  test("is not offered on a comment thread, whether or not its post loaded", () => {
    render({
      setContent: vi.fn(),
      sourceId: "post-1",
      contactInbox: { channel: "instagram", inboxId: "inbox-1" },
    })

    expect(sendPost()).toBeNull()
  })
})
