import { isInboxThreadControlActive } from "@chatbotx.io/database/partials"
import { inboxService } from "../inbox/service"
import { META_BUSINESS_AGENT_ADAPTERS } from "./adapters"
import { queueRefreshQuietly, type RoutingRefreshPorts } from "./auto-take"
import type { REPLY_MONITORING_STATES } from "./constants"
import { type MetaBusinessAgentRequest, requireTarget } from "./runtime"
import type { MetaBusinessAgentTarget } from "./target"

/**
 * Whether ChatbotX can SEE the replies of other responders on a number, which
 * the "no reply seen" check needs. Without it every customer would look
 * unanswered.
 */
export type ReplyMonitoring = (typeof REPLY_MONITORING_STATES)[number]

type ResolveReplyMonitoringInput = {
  /** The business granted ChatbotX standby (listen-only) access. */
  isStandbyGranted: boolean
  /** When routing traffic was last seen on the inbox; `null` = never. */
  standbySeenAt: Date | null
  now: Date
}

/**
 * Both prerequisites: the grant is on, and standby traffic arrived within the
 * last 30 days (a missing standby subscription looks exactly like silence, so a
 * granted number that heard nothing for 30 days is reported as unavailable).
 */
export const resolveReplyMonitoring = (
  input: ResolveReplyMonitoringInput,
): ReplyMonitoring =>
  input.isStandbyGranted &&
  isInboxThreadControlActive(input.standbySeenAt, input.now)
    ? "available"
    : "unavailable"

/**
 * Reads the two prerequisites from stored data (no provider call). The
 * traffic stamp is `Inbox.threadControlSeenAt`, refreshed (at most daily) by
 * every routing delivery, standby ones included.
 *
 * `armedSince` is when a reply watch was armed from a standby delivery, which
 * proved the grant at that moment. The stored snapshot then vetoes the grant
 * only when it was checked AFTER that (real evidence it was revoked); an older
 * one is just stale.
 */
export const readReplyMonitoring = async (
  request: Pick<MetaBusinessAgentRequest, "workspaceId" | "inboxId">,
  now: Date = new Date(),
  armedSince: Date | null = null,
): Promise<ReplyMonitoring> => {
  const target = await requireTarget(request)
  const [state, inbox] = await Promise.all([
    META_BUSINESS_AGENT_ADAPTERS[target.channel].readTakeCapability(request),
    inboxService.find({
      where: { id: request.inboxId, workspaceId: request.workspaceId },
    }),
  ])
  const isSnapshotNewer =
    armedSince !== null &&
    state?.checkedAt != null &&
    state.checkedAt.getTime() > armedSince.getTime()
  return resolveReplyMonitoring({
    isStandbyGranted:
      (state?.isStandbyGranted ?? false) ||
      (armedSince !== null && !isSnapshotNewer),
    standbySeenAt: inbox?.threadControlSeenAt ?? null,
    now,
  })
}

/**
 * Monitoring for a customer message that arrived on the STANDBY feed. That
 * delivery is itself proof of both prerequisites (Meta delivers standby only to
 * standby-access holders, and it is routing traffic right now), so the stored
 * routing snapshot, stale when the agent was enabled outside ChatbotX, does not
 * decide here. When the snapshot disagrees, the deduped routing refresh is
 * queued so the stored state (and the panel) converges.
 */
export const readStandbyDeliveryMonitoring = async (
  request: Pick<MetaBusinessAgentRequest, "workspaceId" | "inboxId">,
  ports: Pick<RoutingRefreshPorts, "queueRoutingRefresh">,
  now: Date = new Date(),
  /** The number's target when the caller already resolved it (one lookup per message, not one per read). */
  knownTarget?: MetaBusinessAgentTarget,
): Promise<ReplyMonitoring> => {
  const target = knownTarget ?? (await requireTarget(request))
  const state =
    await META_BUSINESS_AGENT_ADAPTERS[target.channel].readTakeCapability(
      request,
    )
  if (!state?.isStandbyGranted) {
    await queueRefreshQuietly(request, ports)
  }
  return resolveReplyMonitoring({
    isStandbyGranted: true,
    standbySeenAt: now,
    now,
  })
}
