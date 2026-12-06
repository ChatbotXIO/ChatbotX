import {
  type ConversionSetupReasonCode,
  classifyingReason,
  type DestinationSetup,
  hasConnection,
  isConnected,
  reasonClassification,
} from "@chatbotx.io/business/conversions/setup-vocabulary"
import { describe, expect, test } from "vitest"
import { disabledReasonFor } from "@/features/conversions/lib/access"
import {
  firstUnfinishedStep,
  fixActionOf,
  fixStepOf,
  reasonHelpKey,
  reasonLabelKey,
  statusLabelKey,
  stepDisplayStatus,
} from "@/features/conversions/lib/destination-status"
import { makeConversionsAccess } from "./helpers/conversions-access"

type Step = {
  key: "connect" | "whenToSend" | "testSend" | "live" | "receiving"
  status: "done" | "actionNeeded" | "blocked" | "waiting"
  required: boolean
  reasonCode: ConversionSetupReasonCode | null
  fixAction:
    | "connect"
    | "reconnect"
    | "addRule"
    | "turnOffTestMode"
    | "sendTest"
    | null
}

const step = (
  key: Step["key"],
  reasonCode: Step["reasonCode"],
  overrides: Partial<Step> = {},
): Step => ({
  key,
  status: reasonCode ? "actionNeeded" : "done",
  required: key !== "testSend",
  reasonCode,
  fixAction: null,
  ...overrides,
})

const setupOf = (
  classification: Extract<
    DestinationSetup,
    { stage: unknown }
  >["classification"],
  steps: Step[],
  stage: Step["key"] | null,
): DestinationSetup =>
  ({
    classification,
    stage,
    steps: steps.map((candidate) => ({
      ...candidate,
      detail: {},
      checkedAt: null,
    })),
  }) as DestinationSetup

describe("destination status wording", () => {
  test("a ready destination reads as the classification, not a reason", () => {
    const setup = setupOf("ready", [step("connect", null)], null)
    expect(classifyingReason(setup)).toBeNull()
    expect(statusLabelKey(setup)).toBe("conversions.status.ready")
  })

  test("the label is the reason whose server classification matches, so test mode beats a missing rule", () => {
    const setup = setupOf(
      "needsAttention",
      [
        step("connect", null),
        step("whenToSend", "noSendingSource", { fixAction: "addRule" }),
        step("live", "testModeOn", { fixAction: "turnOffTestMode" }),
      ],
      "whenToSend",
    )
    expect(classifyingReason(setup)).toBe("testModeOn")
    expect(statusLabelKey(setup)).toBe(reasonLabelKey.testModeOn)
    expect(fixActionOf(setup)).toBe("turnOffTestMode")
    expect(fixStepOf(setup)).toBe("live")
  })

  test("a setup that is only unfinished names its missing rule and opens that step", () => {
    const setup = setupOf(
      "setupNotFinished",
      [
        step("connect", null),
        step("whenToSend", "noSendingSource", { fixAction: "addRule" }),
      ],
      "whenToSend",
    )
    expect(statusLabelKey(setup)).toBe(reasonLabelKey.noSendingSource)
    expect(fixStepOf(setup)).toBe("whenToSend")
  })

  test("only reasons the server classifies as needing attention carry a help line", () => {
    const withHelp = Object.entries(reasonHelpKey).filter(
      ([, key]) => key !== null,
    )
    expect(withHelp.length).toBeGreaterThan(0)
    for (const [reason] of withHelp) {
      expect(
        reasonClassification[reason as keyof typeof reasonClassification],
      ).toBe("needsAttention")
    }
  })

  test("a reason that never classifies (never tested) is never the status", () => {
    const setup = setupOf(
      "ready",
      [
        step("connect", null),
        step("testSend", "neverTested", { fixAction: "sendTest" }),
      ],
      null,
    )
    expect(classifyingReason(setup)).toBeNull()
  })
})

describe("stepDisplayStatus", () => {
  test("a recommended step that is not done is a suggestion, never Needs action", () => {
    expect(stepDisplayStatus({ status: "actionNeeded", required: false })).toBe(
      "recommended",
    )
    expect(stepDisplayStatus({ status: "actionNeeded", required: true })).toBe(
      "actionNeeded",
    )
  })

  test("every other state reads as it is, required or not", () => {
    for (const status of ["done", "blocked", "waiting"] as const) {
      expect(stepDisplayStatus({ status, required: false })).toBe(status)
      expect(stepDisplayStatus({ status, required: true })).toBe(status)
    }
  })
})

describe("hasConnection", () => {
  const connectStep = (
    reasonCode: Step["reasonCode"],
    overrides: Partial<Step> = {},
  ) => setupOf("ready", [step("connect", reasonCode, overrides)], "connect")

  test("a working connection and one that needs a reconnect both hold a connection", () => {
    expect(hasConnection(connectStep(null))).toBe(true)
    expect(hasConnection(connectStep("reconnect"))).toBe(true)
  })

  test("not connected, a failed first connect and an unavailable channel do not", () => {
    expect(hasConnection(connectStep("notConnected"))).toBe(false)
    expect(hasConnection(connectStep("connectFailed"))).toBe(false)
    expect(
      hasConnection(connectStep("channelUnsupported", { status: "blocked" })),
    ).toBe(false)
  })
})

describe("isConnected", () => {
  const connectStep = (
    reasonCode: Step["reasonCode"],
    overrides: Partial<Step> = {},
  ) => setupOf("ready", [step("connect", reasonCode, overrides)], "connect")

  test("only a connection that works can send now", () => {
    expect(isConnected(connectStep(null))).toBe(true)
  })

  test("a connection that needs a reconnect, a failed connect and an unsupported login cannot", () => {
    expect(isConnected(connectStep("reconnect"))).toBe(false)
    expect(isConnected(connectStep("connectFailed"))).toBe(false)
    expect(
      isConnected(connectStep("channelUnsupported", { status: "blocked" })),
    ).toBe(false)
  })
})

describe("firstUnfinishedStep", () => {
  test("is the server's stage when there is one", () => {
    const setup = setupOf(
      "setupNotFinished",
      [step("connect", null), step("whenToSend", "noSendingSource")],
      "whenToSend",
    )
    expect(firstUnfinishedStep(setup)).toBe("whenToSend")
  })

  test("falls back to the first step that is not done, then to the last", () => {
    const optionalOpen = setupOf(
      "ready",
      [
        step("connect", null),
        step("testSend", "neverTested", { required: false }),
      ],
      null,
    )
    expect(firstUnfinishedStep(optionalOpen)).toBe("testSend")
    const allDone = setupOf("ready", [step("connect", null)], null)
    expect(firstUnfinishedStep(allDone)).toBe("receiving")
  })
})

describe("disabledReasonFor", () => {
  const member = makeConversionsAccess()

  test("writes need the conversions permission and a live trial", () => {
    expect(disabledReasonFor(member, "write")).toBeNull()
    expect(disabledReasonFor({ ...member, canSend: false }, "write")).toBe(
      "noPermission",
    )
    expect(disabledReasonFor({ ...member, isExpired: true }, "write")).toBe(
      "expired",
    )
  })

  test("connecting and changing the dataset need a super admin and a live trial", () => {
    expect(disabledReasonFor(member, "admin")).toBe("superAdminRequired")
    const admin = { ...member, isSuperAdmin: true }
    expect(disabledReasonFor(admin, "admin")).toBeNull()
    expect(disabledReasonFor({ ...admin, isExpired: true }, "admin")).toBe(
      "expired",
    )
  })

  test("disconnect is cleanup: still allowed to a super admin on an expired trial", () => {
    const admin = { ...member, isSuperAdmin: true, isExpired: true }
    expect(disabledReasonFor(admin, "cleanup")).toBeNull()
    expect(disabledReasonFor(member, "cleanup")).toBe("superAdminRequired")
  })
})
