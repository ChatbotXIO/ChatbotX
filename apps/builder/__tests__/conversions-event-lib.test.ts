// @vitest-environment node
import { describe, expect, test } from "vitest"
import { explainedRefusalKeys } from "@/features/conversions/lib/event-actions"
import { conversionsEventsPath } from "@/features/conversions/lib/event-filters"
import {
  emptyDraft,
  identifierIssues,
  isCustomerStepComplete,
  isEventStepComplete,
  maskEmail,
  maskPhone,
  OTHER_EVENT,
  oldestSendableAt,
  type SendEventDraft,
  sendWindowDays,
  toChatEvent,
  toOfflineEvent,
  whenIssue,
} from "@/features/conversions/lib/send-event"

const NOW = new Date("2026-12-05T12:00:00Z")
/** The workspace target country the phone fields are read in. */
const COUNTRY = "VN"
const DAY_MS = 24 * 60 * 60 * 1000
const ago = (days: number) => new Date(NOW.getTime() - days * DAY_MS)

describe("send windows", () => {
  test("come from the shared action-source policy: in-store sales reach further back than chat events", () => {
    expect(sendWindowDays.inStore).toBeGreaterThan(sendWindowDays.chat)
    expect(oldestSendableAt("chat", NOW).getTime()).toBe(
      NOW.getTime() - sendWindowDays.chat * DAY_MS,
    )
  })
})

describe("Closed actions of an event", () => {
  const open = { allowed: true as const }
  const closed = (
    reason: Extract<
      Parameters<typeof explainedRefusalKeys>[0]["retry"],
      { reason?: string }
    >["reason"],
  ) => ({ allowed: false as const, reason })

  test("an open action explains nothing", () => {
    expect(explainedRefusalKeys({ retry: open, resend: open })).toEqual([])
  })

  test.each([
    "notMetaEvent",
    "notFailed",
    "stillSending",
    "testEvent",
  ] as const)("%s simply does not apply, so nothing is said", (reason) => {
    expect(
      explainedRefusalKeys({ retry: closed(reason), resend: closed(reason) }),
    ).toEqual([])
  })

  test("a customer outside the member's contacts is explained once, with the same line for both actions", () => {
    expect(
      explainedRefusalKeys({
        retry: closed("contactNotAccessible"),
        resend: closed("contactNotAccessible"),
      }),
    ).toEqual(["conversions.events.actions.refusals.contactNotAccessible"])
  })

  test("an in-store event closed for a member limited to assigned contacts has its own line", () => {
    expect(
      explainedRefusalKeys({
        retry: closed("assignedContactsOnly"),
        resend: closed("assignedContactsOnly"),
      }),
    ).toEqual(["conversions.events.actions.refusals.assignedContactsOnly"])
  })

  test("an event too old for both actions says so once", () => {
    expect(
      explainedRefusalKeys({
        retry: closed("tooOld"),
        resend: closed("tooOld"),
      }),
    ).toHaveLength(1)
  })

  test("Retry refused as outcome unknown and Send as new event refused as too old are two lines", () => {
    expect(
      explainedRefusalKeys({
        retry: closed("outcomeUnknown"),
        resend: closed("tooOld"),
      }),
    ).toHaveLength(2)
  })

  test("a retired event and a disconnected destination are told apart", () => {
    const keys = [
      explainedRefusalKeys({
        retry: closed("orderEventSentAgain"),
        resend: closed("orderEventSentAgain"),
      }),
      explainedRefusalKeys({
        retry: closed("destinationNotConnected"),
        resend: closed("destinationNotConnected"),
      }),
    ]
    expect(keys[0]).not.toEqual(keys[1])
  })
})

describe("Events page path", () => {
  test("carries only the filters it is given", () => {
    expect(conversionsEventsPath("w1")).toBe("/space/w1/conversions/events")
    expect(
      conversionsEventsPath("w1", {
        destinations: ["meta:messenger:1", "meta:whatsapp:2"],
        status: "failed",
        range: 7,
      }),
    ).toBe(
      "/space/w1/conversions/events?destination=meta%3Amessenger%3A1%2Cmeta%3Awhatsapp%3A2&status=failed&range=7",
    )
  })
})

describe("Send event draft", () => {
  const draft = (overrides: Partial<SendEventDraft> = {}): SendEventDraft => ({
    ...emptyDraft(null),
    currency: "VND",
    ...overrides,
  })

  test("a chatted customer needs a picked customer; an in-store sale needs a destination and a phone or email", () => {
    expect(isCustomerStepComplete(draft(), COUNTRY)).toBe(false)
    expect(
      isCustomerStepComplete(
        draft({ contact: { id: "9", name: "A" } }),
        COUNTRY,
      ),
    ).toBe(true)
    expect(isCustomerStepComplete(draft({ kind: "inStore" }), COUNTRY)).toBe(
      false,
    )
    expect(
      isCustomerStepComplete(
        draft({ kind: "inStore", destinationKey: "k", phone: " " }),
        COUNTRY,
      ),
    ).toBe(false)
    expect(
      isCustomerStepComplete(
        draft({ kind: "inStore", destinationKey: "k", email: "a@b.co" }),
        COUNTRY,
      ),
    ).toBe(true)
  })

  test("a purchase needs an order or a positive value; a lead needs contact details; Other needs a name", () => {
    expect(isEventStepComplete(draft(), NOW, COUNTRY)).toBe(false)
    expect(isEventStepComplete(draft({ value: "0" }), NOW, COUNTRY)).toBe(false)
    expect(isEventStepComplete(draft({ value: "350000" }), NOW, COUNTRY)).toBe(
      true,
    )
    expect(isEventStepComplete(draft({ orderNumber: 12 }), NOW, COUNTRY)).toBe(
      true,
    )
    expect(isEventStepComplete(draft({ event: "lead" }), NOW, COUNTRY)).toBe(
      false,
    )
    expect(
      isEventStepComplete(
        draft({ event: "lead", phone: "0912345678" }),
        NOW,
        COUNTRY,
      ),
    ).toBe(true)
    expect(
      isEventStepComplete(
        draft({ kind: "inStore", event: OTHER_EVENT }),
        NOW,
        COUNTRY,
      ),
    ).toBe(false)
    expect(
      isEventStepComplete(
        draft({ kind: "inStore", event: OTHER_EVENT, customName: "Visit" }),
        NOW,
        COUNTRY,
      ),
    ).toBe(true)
  })

  test("a typed phone or email the server would refuse blocks the step, an empty one never does", () => {
    const inStore = (patch: Partial<SendEventDraft>) =>
      draft({ kind: "inStore", destinationKey: "k", ...patch })

    expect(identifierIssues(draft(), COUNTRY)).toEqual({
      phone: false,
      email: false,
    })
    expect(
      identifierIssues(draft({ phone: "12", email: "not-an-email" }), COUNTRY),
    ).toEqual({ phone: true, email: true })
    expect(
      isCustomerStepComplete(inStore({ email: "not-an-email" }), COUNTRY),
    ).toBe(false)
    expect(
      isCustomerStepComplete(inStore({ phone: "0912345678" }), COUNTRY),
    ).toBe(true)
    expect(
      isCustomerStepComplete(
        inStore({ phone: "0912345678", email: "nope" }),
        COUNTRY,
      ),
    ).toBe(false)
    expect(
      isEventStepComplete(
        draft({ event: "lead", email: "not-an-email" }),
        NOW,
        COUNTRY,
      ),
    ).toBe(false)
  })

  test("a time is explained: unreadable, in the future, or older than the kind's window", () => {
    const local = (date: Date) => date.toISOString().slice(0, 16)

    expect(whenIssue(draft(), NOW)).toBeNull()
    expect(whenIssue(draft({ occurredAt: local(ago(1)) }), NOW)).toBeNull()
    expect(whenIssue(draft({ occurredAt: "garbage" }), NOW)).toBe("invalid")
    expect(
      whenIssue(
        draft({ occurredAt: local(new Date(NOW.getTime() + DAY_MS)) }),
        NOW,
      ),
    ).toBe("future")
    expect(
      whenIssue(
        draft({ occurredAt: local(ago(sendWindowDays.chat + 1)) }),
        NOW,
      ),
    ).toBe("tooOld")
    expect(
      whenIssue(
        draft({
          kind: "inStore",
          occurredAt: local(ago(sendWindowDays.chat + 1)),
        }),
        NOW,
      ),
    ).toBeNull()
  })

  test("a typed value is money, so it needs the currency it is in", () => {
    expect(
      isEventStepComplete(draft({ value: "10", currency: "" }), NOW, COUNTRY),
    ).toBe(false)
    expect(
      isEventStepComplete(
        draft({ orderNumber: 12, currency: "" }),
        NOW,
        COUNTRY,
      ),
    ).toBe(true)
  })

  test("the review shows a phone by its last digits and an email by its first letter and domain, and never the whole of either", () => {
    expect(maskPhone(" +84901234567 ")).toBe("••••••••4567")
    expect(maskPhone("123")).toBe("123")
    expect(maskEmail("lan.tran@example.com")).toBe("l•••@example.com")
    expect(maskEmail("not-an-email")).toBe("•••")
  })

  test.each([
    "1,5",
    "abc",
    "NaN",
    "Infinity",
    "-3",
    " ",
  ])("a value that is not a positive number (%j) cannot be reviewed, so it never reaches a currency formatter", (value) => {
    expect(isEventStepComplete(draft({ value }), NOW, COUNTRY)).toBe(false)
  })

  test("a chat event's time follows the 7 day chat window and may not be in the future", () => {
    const chat = draft({ value: "10" })
    const local = (date: Date) => date.toISOString().slice(0, 16)

    expect(
      isEventStepComplete({ ...chat, occurredAt: local(ago(3)) }, NOW, COUNTRY),
    ).toBe(true)
    expect(
      isEventStepComplete(
        { ...chat, occurredAt: local(ago(sendWindowDays.chat + 1)) },
        NOW,
        COUNTRY,
      ),
    ).toBe(false)
    expect(
      isEventStepComplete(
        { ...chat, occurredAt: local(new Date(NOW.getTime() + DAY_MS)) },
        NOW,
        COUNTRY,
      ),
    ).toBe(false)
  })

  test("the time the seller picked is sent for a chatted customer; left empty it is left to the server", () => {
    expect(
      toChatEvent(draft({ value: "10", occurredAt: "2026-12-04T10:00" }))
        .occurredAt,
    ).toEqual(new Date("2026-12-04T10:00"))
    expect(toChatEvent(draft({ value: "10" })).occurredAt).toBeUndefined()
  })

  test("an in-store time outside the window, or in the future, cannot be reviewed", () => {
    const inStore = draft({ kind: "inStore", value: "10" })
    const local = (date: Date) => date.toISOString().slice(0, 16)

    expect(isEventStepComplete(inStore, NOW, COUNTRY)).toBe(true)
    expect(
      isEventStepComplete(
        { ...inStore, occurredAt: local(ago(10)) },
        NOW,
        COUNTRY,
      ),
    ).toBe(true)
    expect(
      isEventStepComplete(
        { ...inStore, occurredAt: local(ago(sendWindowDays.inStore + 2)) },
        NOW,
        COUNTRY,
      ),
    ).toBe(false)
    expect(
      isEventStepComplete(
        { ...inStore, occurredAt: local(new Date(NOW.getTime() + DAY_MS)) },
        NOW,
        COUNTRY,
      ),
    ).toBe(false)
  })

  test("an order replaces the typed value and currency in what is sent", () => {
    const withOrder = draft({
      orderNumber: 12,
      value: "99",
      currency: "usd",
      contact: { id: "9", name: "A" },
    })

    expect(toChatEvent(withOrder)).toMatchObject({
      event: "purchase",
      orderNumber: 12,
      value: undefined,
      currency: undefined,
    })
    expect(
      toOfflineEvent({ ...withOrder, kind: "inStore" }, "ui-1"),
    ).toMatchObject({
      orderNumber: 12,
      value: undefined,
      eventId: "ui-1",
    })
  })

  test("a typed value is sent with its chosen currency, and blank contact details are left out", () => {
    const typed = draft({
      kind: "inStore",
      value: "350000",
      currency: "VND",
      phone: "0901",
      email: "  ",
    })

    expect(toOfflineEvent(typed, "ui-2")).toMatchObject({
      value: "350000",
      currency: "VND",
      customer: { phone: "0901", email: undefined },
    })
  })

  test("a chatted customer is never reported with a free-named event", () => {
    expect(() => toChatEvent(draft({ event: OTHER_EVENT }))).toThrow()
  })
})
