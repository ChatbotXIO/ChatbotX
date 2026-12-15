import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  record: vi.fn(),
  resolve: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  recordTiktokContactEvent: mocks.record,
}))
vi.mock("@chatbotx.io/variables", () => ({
  resolveContactVariablesDeep: mocks.resolve,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { warn: vi.fn() },
}))

import {
  handleSendTiktokEventStep,
  tiktokEventStepKey,
} from "../src/integration/handlers/tiktok-events/send-tiktok-event-step-handler"

const props = (step: Record<string, unknown>, flowExecutionKey?: string) =>
  ({
    step: { id: "5", eventName: "Purchase", ...step },
    contactInbox: { id: "ci-1" },
    conversation: { id: "c-1", workspaceId: "1", contactId: "7" },
    flowExecutionKey,
  }) as never

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolve.mockImplementation((_id, fields) => Promise.resolve(fields))
  mocks.record.mockResolvedValue({ status: "queued", eventRowId: "900" })
})

describe("tiktokEventStepKey", () => {
  test("an order id makes the order one event for this step", () => {
    expect(
      tiktokEventStepKey({
        stepId: "5",
        contactInboxId: "ci-1",
        orderId: "A-1",
        flowExecutionKey: "job-1",
      }),
    ).toBe("flow-step:5:order:A-1")
  })

  test("without one, retries of a run share its key", () => {
    const key = (flowExecutionKey: string) =>
      tiktokEventStepKey({
        stepId: "5",
        contactInboxId: "ci-1",
        orderId: undefined,
        flowExecutionKey,
      })
    expect(key("job-1")).toBe(key("job-1"))
    expect(key("flow-inline-x")).not.toBe(key("flow-inline-x"))
  })
})

const recorded = (state: string, created = true) => ({
  status: "recorded",
  state,
  eventRowId: "1",
  created,
})

describe("handleSendTiktokEventStep", () => {
  test("resolves the variables and records the event", async () => {
    mocks.record.mockResolvedValue(recorded("queued"))
    mocks.resolve.mockResolvedValue({
      value: "100",
      currency: "VND",
      orderId: " A-1 ",
    })
    const result = await handleSendTiktokEventStep(
      props({ value: "{{total}}", currency: "VND", orderId: "{{order}}" }),
    )
    expect(result).toEqual({ status: "success", result: null })
    expect(mocks.record).toHaveBeenCalledWith({
      workspaceId: "1",
      contactId: "7",
      eventName: "Purchase",
      value: "100",
      currency: "VND",
      orderId: "A-1",
      eventKey: "flow-step:5:order:A-1",
    })
  })

  test("an event stored or already sent is a success", async () => {
    for (const state of ["queued", "recorded", "sent"] as const) {
      mocks.record.mockResolvedValueOnce(recorded(state, false))
      expect((await handleSendTiktokEventStep(props({}))).status).toBe(
        "success",
      )
    }
  })

  test("an earlier run that ended unsent takes the error path", async () => {
    for (const [state, message] of [
      ["failed", "tiktok_events_send_failed"],
      ["skipped", "tiktok_events_not_connected"],
    ] as const) {
      mocks.record.mockResolvedValueOnce(recorded(state, false))
      expect(await handleSendTiktokEventStep(props({}))).toEqual({
        status: "error",
        result: null,
        errorMessage: message,
      })
    }
  })

  test("each refusal takes the error path with its reason", async () => {
    for (const [reason, message] of [
      ["notConnected", "tiktok_events_not_connected"],
      ["noCustomerIdentity", "tiktok_events_no_customer_identity"],
      ["invalidValue", "tiktok_events_invalid_value"],
    ] as const) {
      mocks.record.mockResolvedValueOnce({ status: "refused", reason })
      expect(await handleSendTiktokEventStep(props({}))).toEqual({
        status: "error",
        result: null,
        errorMessage: message,
      })
    }
  })

  test("a failure takes the error path", async () => {
    mocks.record.mockRejectedValue(new Error("db down"))
    expect(await handleSendTiktokEventStep(props({}))).toMatchObject({
      status: "error",
      errorMessage: "tiktok_events_record_failed",
    })
  })
})
