import type {
  AgentSettings,
  AiAudience,
} from "@chatbotx.io/integration-meta-business-agent"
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

/** Why a number cannot be asked about its agent at all. */
export type BlockedProbe = {
  kind: "blocked"
  status: Extract<AgentStatus, "notSupported" | "termsRequired" | "noAccess">
}

/** Meta says the number is not eligible (e.g. its country). */
export type IneligibleProbe = { kind: "ineligible"; reason: string | null }

/** Eligible, but no agent was onboarded yet (`settings` is `[]`). */
export type NotSetUpProbe = { kind: "notSetUp" }

export type ConfiguredProbe = { kind: "configured"; settings: AgentSettings }

/** What the first Meta calls found out about a number; the input of `resolveAgentStatus`. */
export type AgentProbe =
  | BlockedProbe
  | IneligibleProbe
  | NotSetUpProbe
  | ConfiguredProbe

export type ResolvedAgentStatus = {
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
const DEFAULT_AUDIENCE: AiAudience = "ALLOWLISTED_ONLY"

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

export type AgentChecklistInput = {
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
