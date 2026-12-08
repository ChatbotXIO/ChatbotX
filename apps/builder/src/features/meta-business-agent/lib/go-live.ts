/** The safe go-live steps (plan B), in order. */
export const GO_LIVE_STEP_IDS = [
  "testChat",
  "testNumbers",
  "routing",
  "turnOn",
  "testPhone",
  "everyone",
  "confirmReply",
] as const

export type GoLiveStepId = (typeof GO_LIVE_STEP_IDS)[number]

export const GO_LIVE_STEP_INDEX = {
  testChat: 0,
  testNumbers: 1,
  routing: 2,
  turnOn: 3,
  testPhone: 4,
  everyone: 5,
  confirmReply: 6,
} as const satisfies Record<GoLiveStepId, number>

export const LAST_GO_LIVE_STEP = GO_LIVE_STEP_IDS.length - 1

// ------------------------------------------------------ Routing verification

type VerificationNotChecked = { status: "notChecked" }
type VerificationChecking = { status: "checking" }
type VerificationFailed = { status: "failed" }
type VerificationPassed = {
  status: "passed"
  /** Roles ChatbotX held before turning on and no longer holds; `null` when no genuine "before" snapshot exists. */
  lost: string[] | null
  /** Roles ChatbotX still holds after turning on. */
  held: string[]
}

/** The post-enable routing check: "Answer everyone" stays locked until it passed. */
export type RoutingVerification =
  | VerificationNotChecked
  | VerificationChecking
  | VerificationFailed
  | VerificationPassed

/** `before` is `null` when no pre-enable snapshot was read (agent already on, reload): only what is held is known. */
export const diffRoles = (
  before: readonly string[] | null,
  after: readonly string[],
): { lost: string[] | null; held: string[] } => ({
  lost: before === null ? null : before.filter((role) => !after.includes(role)),
  held: [...after],
})

/**
 * The one rule for answering everyone, shared by the go-live steps and the
 * audience dialog: the agent is on and the routing was checked after turning on.
 */
export const isEveryoneUnlocked = (
  isOn: boolean,
  verification: RoutingVerification,
): boolean => isOn && verification.status === "passed"

/** Locked only while on: an agent that is off shows no lock (it has nothing to unlock yet). */
export const isEveryoneLocked = (
  isOn: boolean,
  verification: RoutingVerification,
): boolean => isOn && !isEveryoneUnlocked(isOn, verification)

// -------------------------------------------------------------- Warning text

type EscalationState = "held" | "missing" | "unknown"

export type RoutingReadiness = {
  escalation: EscalationState
  monitoring: "available" | "unavailable"
  testList: "readable" | "unreadable"
}

export type MissingPrerequisite = "escalation" | "monitoring" | "testList"

export type RoutingWarning = {
  messageKey: string
  missing: MissingPrerequisite[]
}

export const MISSING_PREREQUISITE_KEYS = {
  escalation: "metaBusinessAgent.goLive.missing.escalation",
  monitoring: "metaBusinessAgent.goLive.missing.monitoring",
  testList: "metaBusinessAgent.goLive.missing.testList",
} as const satisfies Record<MissingPrerequisite, string>

/**
 * The warning about customers outside the test list, chosen from all three
 * prerequisites (plan 6.3 item 8): without the escalation role ChatbotX cannot
 * take chats back, so they get no reply at all.
 */
export const resolveRoutingWarning = ({
  escalation,
  monitoring,
  testList,
}: RoutingReadiness): RoutingWarning => {
  const missing: MissingPrerequisite[] = [
    ...(escalation === "held" ? [] : (["escalation"] as const)),
    ...(monitoring === "available" ? [] : (["monitoring"] as const)),
    ...(testList === "readable" ? [] : (["testList"] as const)),
  ]
  if (escalation === "missing") {
    return { messageKey: "metaBusinessAgent.goLive.warning.wontReply", missing }
  }
  return {
    messageKey:
      missing.length > 0
        ? "metaBusinessAgent.goLive.warning.mayNotReply"
        : "metaBusinessAgent.goLive.warning.mayWait",
    missing,
  }
}

// ------------------------------------------------------------- Next button

export type NextKind =
  | "advance"
  | "turnOn"
  | "verify"
  | "answerEveryone"
  | "finish"

export type NextAction = {
  labelKey: string
  kind: NextKind
  isDisabled: boolean
}

export type NextContext = {
  /** The agent is on (for test numbers or everyone). */
  isOn: boolean
  verification: RoutingVerification
  /** `null` when the test list could not be read. */
  testNumberCount: number | null
}

const ADVANCE_LABEL_KEYS = {
  testChat: "metaBusinessAgent.goLive.next.doneNext",
  testNumbers: "metaBusinessAgent.goLive.next.next",
  routing: "metaBusinessAgent.goLive.next.next",
  turnOn: "metaBusinessAgent.goLive.next.next",
  testPhone: "metaBusinessAgent.goLive.next.itWorks",
  everyone: "metaBusinessAgent.goLive.next.answerEveryone",
  confirmReply: "metaBusinessAgent.goLive.next.finish",
} as const satisfies Record<GoLiveStepId, string>

/** What the main button of a step does; the step's own rules decide when it is enabled. */
export const resolveNextAction = (
  step: GoLiveStepId,
  { isOn, verification, testNumberCount }: NextContext,
): NextAction => {
  const labelKey = ADVANCE_LABEL_KEYS[step]
  const isChecking = verification.status === "checking"
  switch (step) {
    case "testNumbers":
      return { labelKey, kind: "advance", isDisabled: testNumberCount === 0 }
    case "turnOn":
      // A verification from before the agent was turned off proves nothing.
      if (!isOn) {
        return {
          labelKey: "metaBusinessAgent.goLive.next.turnOn",
          kind: "turnOn",
          isDisabled: false,
        }
      }
      if (verification.status === "passed") {
        return { labelKey, kind: "advance", isDisabled: false }
      }
      return {
        labelKey:
          verification.status === "failed"
            ? "metaBusinessAgent.goLive.next.tryAgain"
            : "metaBusinessAgent.goLive.next.checkRouting",
        kind: "verify",
        isDisabled: isChecking,
      }
    case "everyone":
      return {
        labelKey,
        kind: "answerEveryone",
        isDisabled: !isEveryoneUnlocked(isOn, verification),
      }
    case "confirmReply":
      return { labelKey, kind: "finish", isDisabled: false }
    default:
      return { labelKey, kind: "advance", isDisabled: false }
  }
}
