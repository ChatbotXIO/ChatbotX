import type { MetaBusinessAgentChannel } from "@chatbotx.io/utils/channel"
import type { MetaBusinessAgentTarget } from "../target"

type MetaBusinessAgentTargetRef = {
  workspaceId: string
  inboxId: string
}

/** The channel side of Meta's agent: where it is configured and with which token. */
export interface MetaBusinessAgentAdapter<
  TChannel extends MetaBusinessAgentChannel = MetaBusinessAgentChannel,
> {
  /** `null` when the inbox has no connected channel row of this kind. */
  resolveTarget(
    ref: MetaBusinessAgentTargetRef,
  ): Promise<Extract<MetaBusinessAgentTarget, { channel: TChannel }> | null>
}
