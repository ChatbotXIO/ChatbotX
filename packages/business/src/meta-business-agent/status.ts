import type {
  AgentSettings,
  AiAudience,
} from "@chatbotx.io/integration-meta-business-agent"
import type { Audience } from "./audience"
import { metaBusinessAgentNotSetUpException } from "./errors"
import type { MetaBusinessAgentRequest } from "./runtime"
import type {
  AgentChecklist,
  AgentDisablement,
  AgentLiveness,
  AgentStatus,
  BusinessInfo,
  Instruction,
  StoreConnection,
} from "./schema"
import { countFilledBusinessInfoFields } from "./schema"
import type { MetaBusinessAgentTarget } from "./target"

/** `Audience` while the agent answers customers, else why there is none to name. */
export type AudienceReading = Audience | "off" | "unknown"

/** Why a number cannot be asked about its agent at all. */
export type BlockedProbe = {
  kind: "blocked"
  status: Extract<AgentStatus, "notSupported" | "termsRequired" | "noAccess">
}

/** Meta says the number is not eligible (e.g. its country). */
type IneligibleProbe = { kind: "ineligible"; reason: string | null }

/** Eligible, but no agent was onboarded yet (`settings` is `[]`). */
type NotSetUpProbe = { kind: "notSetUp" }

type ConfiguredProbe = { kind: "configured"; settings: AgentSettings }

/** What the first Meta calls found out about a number; the input of `resolveAgentStatus`. */
export type AgentProbe =
  | BlockedProbe
  | IneligibleProbe
  | NotSetUpProbe
  | ConfiguredProbe

type ResolvedAgentStatus = {
  status: AgentStatus
  unavailableReason: string | null
}

const withoutReason = (status: AgentStatus): ResolvedAgentStatus => ({
  status,
  unavailableReason: null,
})

/** The audience Meta answers to once the rollout switch is on. */
const LIVE_STATUS_BY_AUDIENCE: Record<AiAudience, AgentStatus> = {
  EVERYONE: "live",
  ALLOWLISTED_ONLY: "liveForTestNumbers",
}

/** A switched-on agent whose audience Meta did not report is not claimed to be live. */
export const DEFAULT_AUDIENCE: AiAudience = "ALLOWLISTED_ONLY"

/** Settings of the number's own channel; Meta lists one entry per channel. */
export const settingsForTarget = (
  settings: AgentSettings[],
  target: MetaBusinessAgentTarget,
): AgentSettings | undefined =>
  settings.find((entry) => entry.channel === target.channel) ?? settings[0]

/** The number's settings; none means no agent was onboarded yet. */
export const readSettings = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
): Promise<AgentSettings> => {
  const settings = settingsForTarget(
    await request.gateway.getSettings(target),
    target,
  )
  if (!settings) {
    throw metaBusinessAgentNotSetUpException()
  }
  return settings
}

export const resolveAgentStatus = (probe: AgentProbe): ResolvedAgentStatus => {
  switch (probe.kind) {
    case "blocked":
      return withoutReason(probe.status)
    case "ineligible":
      return { status: "unavailable", unavailableReason: probe.reason }
    case "notSetUp":
      return withoutReason("notSetUp")
    case "configured":
      return withoutReason(
        probe.settings.rollout.enabled
          ? LIVE_STATUS_BY_AUDIENCE[
              probe.settings.ai_audience ?? DEFAULT_AUDIENCE
            ]
          : "off",
      )
    default:
      return probe satisfies never
  }
}

type AgentChecklistInput = {
  businessInfo: BusinessInfo
  faqCount: number
  instructions: Pick<Instruction, "reviewStatus">[]
  storeConnection: StoreConnection
}

export const buildAgentChecklist = (
  input: AgentChecklistInput,
): AgentChecklist => {
  const countByStatus = (status: Instruction["reviewStatus"]) =>
    input.instructions.filter((item) => item.reviewStatus === status).length
  return {
    businessInfo: {
      filledFields: countFilledBusinessInfoFields(input.businessInfo),
    },
    faqs: { count: input.faqCount },
    instructions: {
      active: countByStatus("active"),
      inReview: countByStatus("inReview"),
      blocked: countByStatus("blocked"),
    },
    storeConnection: { status: input.storeConnection.status },
  }
}

/**
 * What each resolved status says about whether the agent answers customers.
 * Only a status that is a positive answer about the agent counts as `notLive`;
 * a blocked probe (no access, terms not accepted) says nothing about it.
 */
export const LIVENESS_BY_STATUS: Record<AgentStatus, AgentLiveness> = {
  notSupported: "notLive",
  unavailable: "notLive",
  termsRequired: "unknown",
  noAccess: "unknown",
  notSetUp: "notLive",
  off: "notLive",
  live: "live",
  liveForTestNumbers: "notLive",
}

/**
 * Who the agent answers right now, from the status: `off` is a positive "answers
 * nobody", `unknown` is a status that says nothing (no access, terms), which a
 * caller must retry instead of acting on.
 */
export const AUDIENCE_READING_BY_STATUS: Record<AgentStatus, AudienceReading> =
  {
    notSupported: "off",
    unavailable: "off",
    termsRequired: "unknown",
    noAccess: "unknown",
    notSetUp: "off",
    off: "off",
    live: "everyone",
    liveForTestNumbers: "testNumbersOnly",
  }

/** The same statuses read as "configured and switched off" (the take-back condition). */
export const DISABLEMENT_BY_STATUS: Record<AgentStatus, AgentDisablement> = {
  notSupported: "notDisabled",
  unavailable: "notDisabled",
  termsRequired: "unknown",
  noAccess: "unknown",
  notSetUp: "notDisabled",
  off: "disabled",
  live: "notDisabled",
  liveForTestNumbers: "notDisabled",
}
