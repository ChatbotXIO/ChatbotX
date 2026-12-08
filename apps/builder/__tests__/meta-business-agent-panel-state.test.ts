import { describe, expect, test } from "vitest"
import {
  diffRoles,
  type GoLiveStepId,
  isEveryoneUnlocked,
  type NextContext,
  type NextKind,
  type RoutingVerification,
  resolveNextAction,
  resolveRoutingWarning,
} from "@/features/meta-business-agent/lib/go-live"
import {
  type AgentCardState,
  resolveAgentStateKey,
  resolveCardActions,
} from "@/features/meta-business-agent/lib/panel-state"

const input = (
  state: AgentCardState,
  overrides: Partial<Parameters<typeof resolveAgentStateKey>[0]> = {},
) => ({
  state,
  essentialsDone: 3,
  essentialsTotal: 3,
  instructionsStatus: "active" as const,
  testNumberCount: 0,
  hasTriedTestChat: false,
  ...overrides,
})

describe("resolveAgentStateKey", () => {
  test.each([
    ["live", {}, "onEveryone"],
    ["liveForTestNumbers", { testNumberCount: 0 }, "onTestNoTesters"],
    ["liveForTestNumbers", { testNumberCount: 2 }, "onTest"],
    ["liveForTestNumbers", { testNumberCount: null }, "onTest"],
    ["off", { essentialsDone: 2 }, "missingEssentials"],
    [
      "off",
      { essentialsDone: 2, instructionsStatus: "inReview" },
      "instructionsInReview",
    ],
    [
      "off",
      { essentialsDone: 2, instructionsStatus: "blocked" },
      "missingEssentials",
    ],
    // More than the instructions are missing: Meta's review is not the only wait.
    [
      "off",
      { essentialsDone: 1, instructionsStatus: "inReview" },
      "missingEssentials",
    ],
    ["off", { testNumberCount: 1 }, "offWithTesters"],
    ["off", { hasTriedTestChat: true }, "offTried"],
    ["off", {}, "offReady"],
  ] as const)("%s %j is %s", (state, overrides, expected) => {
    expect(resolveAgentStateKey(input(state, overrides))).toBe(expected)
  })

  test.each([
    "notSetUp",
    "preparing",
    "loadFailed",
    "preparingStale",
    "termsRequired",
  ] as const)("%s has no agent state", (state) => {
    expect(resolveAgentStateKey(input(state))).toBeNull()
  })
})

describe("resolveCardActions", () => {
  test("the first missing essential decides the primary action", () => {
    expect(resolveCardActions("missingEssentials", "faqs", true).primary).toBe(
      "addFaqs",
    )
  })

  test("instructions Meta is reviewing offer the test chat, not an add button", () => {
    expect(
      resolveCardActions("instructionsInReview", "instructions", true),
    ).toEqual({ primary: "tryTestChat", secondary: null })
  })

  test("instructions Meta blocked are edited, not added again", () => {
    expect(
      resolveCardActions("missingEssentials", "instructions", true, "blocked")
        .primary,
    ).toBe("editInstructions")
    expect(
      resolveCardActions("missingEssentials", "instructions", true, "none")
        .primary,
    ).toBe("addInstructions")
  })

  test("on for test numbers has a secondary Answer everyone", () => {
    expect(resolveCardActions("onTest", null, true)).toEqual({
      primary: "messageFromTestPhone",
      secondary: "answerEveryone",
    })
  })

  test("a member gets no action", () => {
    expect(resolveCardActions("onTest", null, false)).toEqual({
      primary: null,
      secondary: null,
    })
  })
})

describe("resolveRoutingWarning", () => {
  const ready = {
    escalation: "held",
    monitoring: "available",
    testList: "readable",
  } as const

  test("all prerequisites met: a bounded wait", () => {
    expect(resolveRoutingWarning(ready)).toEqual({
      messageKey: "metaBusinessAgent.goLive.warning.mayWait",
      missing: [],
    })
  })

  test("a missing escalation role means no replies", () => {
    expect(resolveRoutingWarning({ ...ready, escalation: "missing" })).toEqual({
      messageKey: "metaBusinessAgent.goLive.warning.wontReply",
      missing: ["escalation"],
    })
  })

  test("an unconfirmed escalation role or other gap names every gap", () => {
    expect(
      resolveRoutingWarning({
        escalation: "unknown",
        monitoring: "unavailable",
        testList: "unreadable",
      }),
    ).toEqual({
      messageKey: "metaBusinessAgent.goLive.warning.mayNotReply",
      missing: ["escalation", "monitoring", "testList"],
    })
  })
})

describe("isEveryoneUnlocked", () => {
  const passed: RoutingVerification = { status: "passed", lost: [], held: [] }
  const cases: [boolean, RoutingVerification, boolean][] = [
    [true, passed, true],
    [false, passed, false],
    [true, { status: "notChecked" }, false],
    [true, { status: "failed" }, false],
    [true, { status: "checking" }, false],
  ]

  test.each(cases)("on %s with %j is %s", (isOn, verification, expected) => {
    expect(isEveryoneUnlocked(isOn, verification)).toBe(expected)
  })
})

describe("diffRoles", () => {
  test("lists what ChatbotX lost and what it still holds", () => {
    expect(diffRoles(["a", "b", "c"], ["c"])).toEqual({
      lost: ["a", "b"],
      held: ["c"],
    })
  })
})

describe("resolveNextAction", () => {
  const context = (overrides: Partial<NextContext> = {}): NextContext => ({
    isOn: false,
    verification: { status: "notChecked" },
    testNumberCount: 2,
    ...overrides,
  })

  const cases: [
    string,
    GoLiveStepId,
    Partial<NextContext>,
    NextKind,
    boolean,
  ][] = [
    ["turn on step, agent off", "turnOn", {}, "turnOn", false],
    ["turn on step, agent on", "turnOn", { isOn: true }, "verify", false],
    [
      "turn on step, checking",
      "turnOn",
      { isOn: true, verification: { status: "checking" } },
      "verify",
      true,
    ],
    [
      "turn on step, passed",
      "turnOn",
      { isOn: true, verification: { status: "passed", lost: [], held: [] } },
      "advance",
      false,
    ],
    ["everyone step, not verified", "everyone", {}, "answerEveryone", true],
    ["no test numbers", "testNumbers", { testNumberCount: 0 }, "advance", true],
    ["last step", "confirmReply", {}, "finish", false],
  ]
  test.each(cases)("%s", (_label, step, overrides, kind, isDisabled) => {
    expect(resolveNextAction(step, context(overrides))).toMatchObject({
      kind,
      isDisabled,
    })
  })

  test("a passed check from before the agent was turned off does not skip Turn on", () => {
    expect(
      resolveNextAction(
        "turnOn",
        context({
          isOn: false,
          verification: { status: "passed", lost: [], held: [] },
        }),
      ),
    ).toMatchObject({ kind: "turnOn", isDisabled: false })
  })

  test("answer everyone is locked while the agent is off, even after a pass", () => {
    expect(
      resolveNextAction(
        "everyone",
        context({
          isOn: false,
          verification: { status: "passed", lost: [], held: [] },
        }),
      ).isDisabled,
    ).toBe(true)
  })

  test("a failed check offers Try again", () => {
    expect(
      resolveNextAction(
        "turnOn",
        context({ isOn: true, verification: { status: "failed" } }),
      ).labelKey,
    ).toBe("metaBusinessAgent.goLive.next.tryAgain")
  })
})
