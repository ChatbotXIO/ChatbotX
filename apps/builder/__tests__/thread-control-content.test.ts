import { describe, expect, test } from "vitest"
import {
  formatThreadControlActivity,
  getThreadControlActivity,
  getThreadControlContextCard,
} from "@/features/messages/lib/thread-control-content"

describe("getThreadControlContextCard", () => {
  test("parses a context-only card", () => {
    const card = getThreadControlContextCard({
      type: "threadControlContext",
      context: { type: "summary", text: "Wants a refund" },
    })

    expect(card?.context).toEqual({ type: "summary", text: "Wants a refund" })
    expect(card?.handoverNote).toBeUndefined()
  })

  test("parses a note-only card (handover from a standby-access owner, no context)", () => {
    const card = getThreadControlContextCard({
      type: "threadControlContext",
      handoverNote: "escalated by bot",
    })

    expect(card?.context).toBeUndefined()
    expect(card?.handoverNote).toBe("escalated by bot")
  })

  test("parses a card carrying both context and note", () => {
    const card = getThreadControlContextCard({
      type: "threadControlContext",
      context: { type: "summary", text: "Order 123" },
      handoverNote: "escalated by bot",
    })

    expect(card?.context).toEqual({ type: "summary", text: "Order 123" })
    expect(card?.handoverNote).toBe("escalated by bot")
  })

  test("rejects an empty card (neither context nor note)", () => {
    expect(
      getThreadControlContextCard({ type: "threadControlContext" }),
    ).toBeUndefined()
  })

  test("rejects an unrelated content payload", () => {
    expect(
      getThreadControlContextCard({ type: "somethingElse" }),
    ).toBeUndefined()
  })
})

describe("thread control divider of an automatic take", () => {
  // Echoes the key and its values: the wording itself lives in the message files.
  const t = ((key: string) => key) as unknown as Parameters<
    typeof formatThreadControlActivity
  >[1]

  test.each([
    "agentOff",
    "testOnlyNoReply",
  ])("a take recorded with the %s reason reads as the neutral bot divider", (recoveryReason) => {
    const activity = getThreadControlActivity({
      type: "threadControl",
      event: "taken",
      recoveryReason,
      ownerRole: null,
    })

    expect(activity?.recoveryReason).toBe(recoveryReason)
    expect(formatThreadControlActivity(activity as never, t, "Brand")).toBe(
      "conversationRouting.divider.botTookOver",
    )
  })

  test("a person's take keeps its own divider", () => {
    const activity = getThreadControlActivity({
      type: "threadControl",
      event: "taken",
      ownerRole: null,
    })

    expect(formatThreadControlActivity(activity as never, t, "Brand")).toBe(
      "conversationRouting.divider.takenOver",
    )
  })

  test("an unknown recovery reason is not a valid routing row", () => {
    expect(
      getThreadControlActivity({
        type: "threadControl",
        event: "taken",
        recoveryReason: "somethingElse",
      }),
    ).toBeUndefined()
  })
})

describe("thread control divider of a pass", () => {
  const t = ((key: string, values?: { role?: string }) =>
    values?.role ? `${key}:${values.role}` : key) as unknown as Parameters<
    typeof formatThreadControlActivity
  >[1]
  const read = (ownerRole: string | null) =>
    formatThreadControlActivity(
      getThreadControlActivity({
        type: "threadControl",
        event: "passed",
        ownerRole,
      }) as NonNullable<ReturnType<typeof getThreadControlActivity>>,
      t,
      "Brand",
    )

  test("names the target role", () => {
    expect(read("ai_agent")).toBe(
      "conversationRouting.pass.successTargeted:conversationRouting.roles.ai_agent",
    )
  })

  test("an escalation pass keeps the escalation partner wording", () => {
    expect(read("escalation")).toBe("conversationRouting.pass.success")
  })

  test("an unknown target reads neutral", () => {
    expect(read(null)).toBe("conversationRouting.divider.passed")
  })
})
