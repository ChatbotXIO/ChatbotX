import {
  type AgentDisablement,
  aiHandoverSettingsService,
  metaBusinessAgentService,
  type UnnamedStandbyOwnerResolver,
} from "@chatbotx.io/business"
import { threadControlRoles } from "@chatbotx.io/database/partials"
import {
  type AiHandoverChannel,
  type MetaBusinessAgentChannel,
  parseAiHandoverChannel,
  parseMetaBusinessAgentChannel,
} from "@chatbotx.io/utils/channel"
import { metaBusinessAgentGateway } from "../../lib/meta-business-agent-gateway"

type TakeBackDueInput = {
  workspaceId: string
  inboxId: string
}

/**
 * Whether the channel's AI agent is configured but NOT answering (`disabled`), so
 * a message it holds is ours to answer. `unknown` (the agent's state could not be
 * read) is never taken on a guess: the caller defers and asks again.
 */
type TakeBackDueCheck = (input: TakeBackDueInput) => Promise<AgentDisablement>

/** Channels whose AI agent a customer message can be taken back from. */
type TakeBackChannel = AiHandoverChannel | MetaBusinessAgentChannel

type TakeBackDueChecks = Record<TakeBackChannel, TakeBackDueCheck>

export const parseTakeBackChannel = (
  integrationType: string,
): TakeBackChannel | null =>
  parseAiHandoverChannel(integrationType) ??
  parseMetaBusinessAgentChannel(integrationType)

/**
 * One "is the take-back due" check per channel, so shared code never branches
 * on a channel name.
 */
export const TAKE_BACK_DUE_CHECKS: TakeBackDueChecks = {
  messenger: async (input) =>
    (await aiHandoverSettingsService.isConfiguredAndInactive(input))
      ? "disabled"
      : "notDisabled",
  whatsapp: (input) =>
    metaBusinessAgentService.readDisablement({
      ...input,
      gateway: metaBusinessAgentGateway,
    }),
}

/**
 * The owner of a standby delivery that names none, for a channel where the AI
 * agent owns threads without ever announcing it (called by
 * `threadControlService.recordInboundDelivery` when a thread enters standby, and
 * again while it is standby with no known owner).
 * Meta's routing docs say the Routing Roles API reports only OUR roles, never
 * the primary responder, and no endpoint or webhook names a thread's owner, so
 * the evidence is the agent's own state: switched on for everyone means Meta AI
 * answers (and owns) the thread. `null` = not live or unreadable (the same to the
 * thread, which is asked again later), and an unknown owner is never taken back.
 */
type UnnamedStandbyOwnerResolvers = Record<
  MetaBusinessAgentChannel,
  UnnamedStandbyOwnerResolver
>

export const UNNAMED_STANDBY_OWNER_RESOLVERS: UnnamedStandbyOwnerResolvers = {
  whatsapp: async (input) =>
    (await metaBusinessAgentService.readLiveness({
      ...input,
      gateway: metaBusinessAgentGateway,
    })) === "live"
      ? threadControlRoles.enum.ai_agent
      : null,
}
