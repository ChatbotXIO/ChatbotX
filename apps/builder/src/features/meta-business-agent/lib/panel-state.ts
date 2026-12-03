import type { ESSENTIAL_CHECKLIST_ITEMS } from "@chatbotx.io/business/meta-business-agent/schema"
import type { AgentOverviewResource } from "../schema/agent"

/** Everything the status card can show: the agent's statuses plus two client-side states. */
export type AgentCardState =
  | AgentOverviewResource["status"]
  | "preparing"
  | "loadFailed"
  | "preparingStale"

/** The agent exists (it may be off): the states the setup sections and test chat belong to. */
export const isAgentState = (state: AgentCardState): boolean =>
  state === "off" || state === "live" || state === "liveForTestNumbers"

export type EssentialId = (typeof ESSENTIAL_CHECKLIST_ITEMS)[number]

/** The agent exists and the card shows one of the setup / go-live states below. */
export type AgentStateKey =
  | "missingEssentials"
  | "instructionsInReview"
  | "offReady"
  | "offTried"
  | "offWithTesters"
  | "onTestNoTesters"
  | "onTest"
  | "onEveryone"

/** What a card button does; the panel maps each to a dialog, a scroll or a mutation. */
export type CardActionId =
  | "setUp"
  | "checkAgain"
  | "addBusinessInfo"
  | "addFaqs"
  | "addInstructions"
  | "editInstructions"
  | "tryTestChat"
  | "addPhoneAsTestNumber"
  | "turnOnForTestNumbers"
  | "addTestNumber"
  | "messageFromTestPhone"
  | "answerEveryone"
  | "turnOff"

export const CARD_ACTION_LABEL_KEYS = {
  setUp: "metaBusinessAgent.states.notSetUp.action",
  checkAgain: "metaBusinessAgent.checkAgain",
  addBusinessInfo: "metaBusinessAgent.actions.addBusinessInfo",
  addFaqs: "metaBusinessAgent.actions.addFaqs",
  addInstructions: "metaBusinessAgent.actions.addInstructions",
  editInstructions: "metaBusinessAgent.actions.editInstructions",
  tryTestChat: "metaBusinessAgent.actions.tryTestChat",
  addPhoneAsTestNumber: "metaBusinessAgent.actions.addPhoneAsTestNumber",
  turnOnForTestNumbers: "metaBusinessAgent.actions.turnOnForTestNumbers",
  addTestNumber: "metaBusinessAgent.actions.addTestNumber",
  messageFromTestPhone: "metaBusinessAgent.actions.messageFromTestPhone",
  answerEveryone: "metaBusinessAgent.actions.answerEveryone",
  turnOff: "metaBusinessAgent.status.turnOff",
} as const satisfies Record<CardActionId, string>

/** The first missing essential, as the action that adds it. */
const ADD_ESSENTIAL_ACTIONS = {
  businessInfo: "addBusinessInfo",
  faqs: "addFaqs",
  instructions: "addInstructions",
} as const satisfies Record<EssentialId, CardActionId>

export type CardPill = "off" | "onTestNumbers" | "onEveryone"

type AgentStateConfig = {
  pill: CardPill
  /** Takes `{count}`: the number of test numbers. */
  descriptionKey: string
  /** Shown to a member instead, when it differs. */
  memberDescriptionKey?: string
  /** Shown instead (to everyone) when the test list could not be read, so no count is claimed. */
  unknownCountDescriptionKey?: string
  primary: CardActionId | "addEssential"
  secondary: CardActionId | null
}

/** The one primary action of each state (plan B, "One primary action per state"). */
export const AGENT_STATE_CONFIG = {
  missingEssentials: {
    pill: "off",
    descriptionKey: "metaBusinessAgent.states.missingEssentials",
    primary: "addEssential",
    secondary: null,
  },
  instructionsInReview: {
    pill: "off",
    descriptionKey: "metaBusinessAgent.states.instructionsInReview",
    primary: "tryTestChat",
    secondary: null,
  },
  offReady: {
    pill: "off",
    descriptionKey: "metaBusinessAgent.states.offReady",
    primary: "tryTestChat",
    secondary: null,
  },
  offTried: {
    pill: "off",
    descriptionKey: "metaBusinessAgent.states.offTried",
    primary: "addPhoneAsTestNumber",
    secondary: null,
  },
  offWithTesters: {
    pill: "off",
    descriptionKey: "metaBusinessAgent.states.offWithTesters",
    primary: "turnOnForTestNumbers",
    secondary: null,
  },
  onTestNoTesters: {
    pill: "onTestNumbers",
    descriptionKey: "metaBusinessAgent.states.onTestNoTesters",
    primary: "addTestNumber",
    secondary: null,
  },
  onTest: {
    pill: "onTestNumbers",
    descriptionKey: "metaBusinessAgent.states.onTest",
    memberDescriptionKey: "metaBusinessAgent.states.onTestMember",
    unknownCountDescriptionKey: "metaBusinessAgent.states.onTestUnknownCount",
    primary: "messageFromTestPhone",
    secondary: "answerEveryone",
  },
  onEveryone: {
    pill: "onEveryone",
    descriptionKey: "metaBusinessAgent.states.onEveryone",
    primary: "turnOff",
    secondary: null,
  },
} as const satisfies Record<AgentStateKey, AgentStateConfig>

/** Where the instructions stand: only `active` ones count as done. */
export type InstructionsStatus = "active" | "inReview" | "blocked" | "none"

export const resolveInstructionsStatus = ({
  active,
  inReview,
  blocked,
}: {
  active: number
  inReview: number
  blocked: number
}): InstructionsStatus => {
  if (active > 0) {
    return "active"
  }
  if (inReview > 0) {
    return "inReview"
  }
  return blocked > 0 ? "blocked" : "none"
}

export type CardStateInput = {
  state: AgentCardState
  essentialsDone: number
  essentialsTotal: number
  /** `none` before the checklist is known. */
  instructionsStatus: InstructionsStatus
  /** `null` when the test list could not be read. */
  testNumberCount: number | null
  hasTriedTestChat: boolean
}

/** The agent's card state, or `null` for the states before the agent exists. */
export const resolveAgentStateKey = ({
  state,
  essentialsDone,
  essentialsTotal,
  instructionsStatus,
  testNumberCount,
  hasTriedTestChat,
}: CardStateInput): AgentStateKey | null => {
  if (state === "live") {
    return "onEveryone"
  }
  if (state === "liveForTestNumbers") {
    return testNumberCount === 0 ? "onTestNoTesters" : "onTest"
  }
  if (state !== "off") {
    return null
  }
  if (essentialsDone < essentialsTotal) {
    // Only the instructions are missing and Meta is reviewing them: nothing
    // is left for the owner to add, and the test chat already works.
    return essentialsDone === essentialsTotal - 1 &&
      instructionsStatus === "inReview"
      ? "instructionsInReview"
      : "missingEssentials"
  }
  if ((testNumberCount ?? 0) > 0) {
    return "offWithTesters"
  }
  return hasTriedTestChat ? "offTried" : "offReady"
}

export type CardActions = {
  primary: CardActionId | null
  secondary: CardActionId | null
}

/** The buttons of a state: none for a member. */
export const resolveCardActions = (
  stateKey: AgentStateKey,
  firstMissingEssential: EssentialId | null,
  canManage: boolean,
  instructionsStatus: InstructionsStatus = "none",
): CardActions => {
  if (!canManage) {
    return { primary: null, secondary: null }
  }
  const config: AgentStateConfig = AGENT_STATE_CONFIG[stateKey]
  if (config.primary !== "addEssential") {
    return { primary: config.primary, secondary: config.secondary }
  }
  if (firstMissingEssential === null) {
    return { primary: null, secondary: config.secondary }
  }
  // Meta blocked the only instructions: they need editing, not adding.
  const isFixingInstructions =
    firstMissingEssential === "instructions" && instructionsStatus === "blocked"
  return {
    primary: isFixingInstructions
      ? "editInstructions"
      : ADD_ESSENTIAL_ACTIONS[firstMissingEssential],
    secondary: config.secondary,
  }
}
