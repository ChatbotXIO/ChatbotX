// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  chat: vi.fn(),
  offline: vi.fn(),
  invalidate: vi.fn(),
}))

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}))
vi.mock("@/hooks/routing", () => ({ useWorkspaceId: () => "ws-1" }))
vi.mock("@/features/conversions/actions/event", () => ({
  sendConversionContactEventAction: mocks.chat,
  sendConversionEventsAction: mocks.offline,
}))
vi.mock("@/features/conversions/hooks/use-conversions", () => ({
  useInvalidateConversions: () => mocks.invalidate,
}))

const { useSendEvent } = await import(
  "@/features/conversions/hooks/use-send-event"
)
const { emptyDraft } = await import("@/features/conversions/lib/send-event")

type Api = ReturnType<typeof useSendEvent>

const EVENT_ID_PATTERN = /^ui-/

const destination = { destinationKey: "meta:messenger:1" }
const DESTINATION_KEY = "meta:messenger:1"
const SUBMISSION_KEY = "00000000-0000-4000-8000-000000000001"

const chatDraft = {
  ...emptyDraft(null),
  contact: { id: "9", name: "Lan Tran" },
  value: "350000",
  currency: "VND",
}
const inStoreDraft = {
  ...emptyDraft(null),
  kind: "inStore" as const,
  destinationKey: "meta:messenger:1",
  phone: "0901",
  value: "100",
}

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

describe("useSendEvent", () => {
  let container: HTMLDivElement
  let root: Root
  let api: Api

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
    vi.clearAllMocks()
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  const mount = (draft: typeof chatDraft | typeof inStoreDraft) => {
    const Harness = () => {
      api = useSendEvent({
        draft,
        destination: destination as never,
        destinationKey: DESTINATION_KEY,
        submissionKey: SUBMISSION_KEY,
      })
      return null
    }
    act(() => {
      root.render(<Harness />)
    })
  }
  const checked = (extra: object = {}) => ({
    data: {
      success: true,
      kind: "check",
      ready: true,
      issues: [],
      destinationKey: DESTINATION_KEY,
      ...extra,
    },
  })
  const sent = (extra: object = {}) => ({
    data: {
      success: true,
      kind: "sent",
      duplicate: false,
      status: "sent",
      failureReason: null,
      id: "41",
      eventId: "mc_41",
      ...extra,
    },
  })

  test("a chatted customer's dry run is the same request as the send, pinned to the destination the dialog showed", async () => {
    mocks.chat.mockResolvedValue(checked())
    mount(chatDraft)

    act(() => api.check())
    await settle()

    expect(mocks.chat).toHaveBeenCalledWith("ws-1", {
      event: "purchase",
      contactId: "9",
      expectedDestinationKey: DESTINATION_KEY,
      dryRun: true,
      value: "350000",
      currency: "VND",
      orderNumber: undefined,
      email: undefined,
      phone: undefined,
      occurredAt: undefined,
      idempotencyKey: expect.any(String),
    })
    expect(api.readiness).toEqual({ state: "ready" })
  })

  test("the time the seller picked is sent with a chatted event too", async () => {
    mocks.chat.mockResolvedValue(checked())
    mount({ ...chatDraft, occurredAt: "2026-12-04T10:00" })

    act(() => api.check())
    await settle()

    expect(mocks.chat.mock.calls[0]?.[1].occurredAt).toEqual(
      new Date("2026-12-04T10:00"),
    )
  })

  test("a dry run that cannot go out lists each reason once, as stable refusals the browser words", async () => {
    mocks.chat.mockResolvedValue(
      checked({
        ready: false,
        issues: [
          { code: "metaCapiClickIdMissing", message: "English" },
          { code: "metaCapiNotConnected", message: "English" },
          { code: "metaCapiReconnectRequired", message: "English" },
        ],
      }),
    )
    mount(chatDraft)

    act(() => api.check())
    await settle()

    expect(api.readiness).toEqual({
      state: "notReady",
      issues: ["noClickId", "destinationNotConnected"],
    })
  })

  test("a dry run the server refuses with a code is a reason it cannot go out, not an outcome", async () => {
    mocks.chat.mockResolvedValue({
      data: { success: false, refusal: "metaCapiValueInvalid" },
    })
    mount(chatDraft)

    act(() => api.check())
    await settle()

    expect(api.readiness).toEqual({
      state: "notReady",
      issues: ["valueInvalid"],
    })
    expect(api.outcome).toBeNull()
  })

  test("a check that fails unexpectedly says so generically, never with the server's text", async () => {
    mocks.chat.mockResolvedValue({
      serverError: "Some English from the server",
    })
    mount(chatDraft)

    act(() => api.check())
    await settle()

    expect(api.readiness).toEqual({
      state: "notReady",
      issues: ["generic"],
    })
  })

  test("the real send sends the key the dialog owns every time, and a send that Meta did not take names the reason", async () => {
    mocks.chat
      .mockResolvedValueOnce(checked())
      .mockResolvedValue(
        sent({ status: "skipped_no_identity", failureReason: "noClickId" }),
      )
    mount(chatDraft)
    act(() => api.check())
    await settle()

    act(() => api.send())
    await settle()
    act(() => api.send())
    await settle()

    const keys = mocks.chat.mock.calls.map(([, input]) => input.idempotencyKey)
    expect(new Set(keys)).toEqual(new Set([SUBMISSION_KEY]))
    expect(mocks.chat.mock.calls[1]?.[1]).toMatchObject({ dryRun: false })
    expect(api.outcome).toEqual({ kind: "didNotGoOut", reason: "noClickId" })
  })

  test("a chat send that went through reads as sent and refreshes the lists", async () => {
    mocks.chat.mockResolvedValueOnce(sent())
    mount(chatDraft)

    act(() => api.send())
    await settle()

    expect(api.outcome).toEqual({ kind: "sent" })
    expect(mocks.invalidate).toHaveBeenCalled()
  })

  test("a replay is read as what the stored event is: a sent one is replayed, a failed one did not go out", async () => {
    mocks.chat.mockResolvedValueOnce(sent({ duplicate: true }))
    mount(chatDraft)
    act(() => api.send())
    await settle()
    expect(api.outcome).toEqual({ kind: "replayed" })

    mocks.chat.mockResolvedValueOnce(
      sent({
        duplicate: true,
        status: "failed",
        failureReason: "deliveryFailed",
      }),
    )
    act(() => api.send())
    await settle()
    expect(api.outcome).toEqual({
      kind: "didNotGoOut",
      reason: "deliveryFailed",
    })
  })

  test("an event still being delivered reads as queued, with its event to open", async () => {
    mocks.chat.mockResolvedValueOnce(sent({ status: "sending" }))
    mount(chatDraft)

    act(() => api.send())
    await settle()

    expect(api.outcome).toEqual({ kind: "queued", eventId: "mc_41" })
  })

  test("a refused send (for example the order was already sent) is shown as the stable refusal", async () => {
    mocks.chat.mockResolvedValueOnce({
      data: { success: false, refusal: "orderEventAlreadySent" },
    })
    mount(chatDraft)
    act(() => api.send())
    await settle()

    expect(api.outcome).toEqual({
      kind: "refused",
      refusal: "orderEventAlreadySent",
    })
  })

  test("a destination that changed since the first step is refused with its own message", async () => {
    mocks.chat.mockResolvedValueOnce({
      data: { success: false, refusal: "destinationChanged" },
    })
    mount(chatDraft)
    act(() => api.send())
    await settle()

    expect(api.outcome).toEqual({
      kind: "refused",
      refusal: "destinationChanged",
    })
  })

  test("a chat test sends the real event with the per-request code, stores nothing and settles nothing", async () => {
    mocks.chat.mockResolvedValue({
      data: { success: true, kind: "test", destinationKey: DESTINATION_KEY },
    })
    mount(chatDraft)

    act(() => api.sendTest("TEST12345"))
    await settle()

    expect(mocks.chat.mock.calls[0]?.[1]).toMatchObject({
      event: "purchase",
      value: "350000",
      currency: "VND",
      dryRun: false,
      testEventCode: "TEST12345",
      expectedDestinationKey: DESTINATION_KEY,
    })
    expect(api.outcome).toEqual({ kind: "testSent" })
    expect(mocks.invalidate).not.toHaveBeenCalled()
  })

  test("a test Meta refuses is shown as its own refusal", async () => {
    mocks.chat.mockResolvedValue({
      data: { success: false, refusal: "testEventFailed" },
    })
    mount(chatDraft)

    act(() => api.sendTest("TEST12345"))
    await settle()

    expect(api.outcome).toEqual({
      kind: "refused",
      refusal: "testEventFailed",
    })
  })

  test("an in-store dry run goes to the offline route for the locked destination with a stable event id", async () => {
    mocks.offline.mockResolvedValue({
      data: {
        success: true,
        dryRun: true,
        results: [],
        readiness: { ready: true, issues: [] },
      },
    })
    mount(inStoreDraft)

    act(() => api.check())
    await settle()

    const [workspaceId, input] = mocks.offline.mock.calls[0] ?? []
    expect(workspaceId).toBe("ws-1")
    expect(input).toMatchObject({
      destinationKey: "meta:messenger:1",
      dryRun: true,
      events: [
        {
          event: "purchase",
          customer: { phone: "0901" },
          value: "100",
          eventId: expect.stringMatching(EVENT_ID_PATTERN),
        },
      ],
    })
    expect(api.readiness).toEqual({ state: "ready" })
  })

  test("an in-store dry run lists its issues as stable refusals", async () => {
    mocks.offline.mockResolvedValue({
      data: {
        success: true,
        dryRun: true,
        results: [],
        readiness: {
          ready: false,
          issues: [{ code: "eventTooOld", message: "English", index: 0 }],
        },
      },
    })
    mount(inStoreDraft)

    act(() => api.check())
    await settle()

    expect(api.readiness).toEqual({
      state: "notReady",
      issues: ["eventTooOld"],
    })
  })

  test.each([
    ["created", { id: "mc_7" }, { kind: "queued", eventId: "mc_7" }],
    ["created", { testSent: true }, { kind: "testSent" }],
    ["replayed", {}, { kind: "replayed" }],
    [
      "alreadySent",
      { alreadySent: { by: "x", eventId: "mc_1" } },
      { kind: "alreadySent" },
    ],
  ])("an in-store result %s %j reads %j", async (status, extra, expected) => {
    mocks.offline.mockResolvedValue({
      data: {
        success: true,
        dryRun: false,
        results: [{ index: 0, eventId: "e", status, ...extra }],
      },
    })
    mount(inStoreDraft)

    act(() => api.send())
    await settle()

    expect(api.outcome).toEqual(expected)
  })

  test("a rejected in-store event is shown as its stable refusal, not the server's text", async () => {
    mocks.offline.mockResolvedValue({
      data: {
        success: true,
        dryRun: false,
        results: [
          {
            index: 0,
            eventId: null,
            status: "rejected",
            error: { code: "eventTooOld", message: "Too old for Meta." },
          },
        ],
      },
    })
    mount(inStoreDraft)

    act(() => api.send())
    await settle()

    expect(api.outcome).toEqual({ kind: "refused", refusal: "eventTooOld" })
  })

  test("an in-store test sends the same event with the per-request code", async () => {
    mocks.offline.mockResolvedValue({
      data: {
        success: true,
        dryRun: false,
        results: [
          { index: 0, eventId: "e", status: "created", testSent: true },
        ],
      },
    })
    mount(inStoreDraft)

    act(() => api.sendTest("TEST12345"))
    await settle()

    expect(mocks.offline.mock.calls[0]?.[1]).toMatchObject({
      testEventCode: "TEST12345",
    })
    expect(mocks.offline.mock.calls[0]?.[1]).not.toHaveProperty("dryRun", true)
    expect(api.outcome).toEqual({ kind: "testSent" })
  })
})
