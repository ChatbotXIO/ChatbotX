import {
  distributedLock,
  invalidateCacheByTags,
  isLockAcquisitionError,
} from "@chatbotx.io/redis"
import {
  META_BUSINESS_AGENT_CHANNEL_POLICIES,
  type MetaBusinessAgentChannel,
  parseMetaBusinessAgentChannel,
} from "@chatbotx.io/utils/channel"
import { notFoundException } from "../errors"
import { inboxService } from "../inbox/service"
import { logger } from "../logger"
import { META_BUSINESS_AGENT_ADAPTERS } from "./adapters"
import {
  type MetaBusinessAgentOperation,
  mapMetaBusinessAgentFailure,
  metaBusinessAgentBusyException,
} from "./errors"
import type { MetaBusinessAgentGateway } from "./gateway"
import type { MetaBusinessAgentTarget } from "./target"

/** Who is asking about which number, and the provider calls to use. */
export type MetaBusinessAgentRequest = {
  workspaceId: string
  inboxId: string
  gateway: MetaBusinessAgentGateway
}

/** An inbox of the workspace whose channel Meta's agent does not cover. */
type UnsupportedTargetLookup = { kind: "unsupported" }
type SupportedTargetLookup = {
  kind: "supported"
  target: MetaBusinessAgentTarget
}
export type TargetLookup = SupportedTargetLookup | UnsupportedTargetLookup

/** The inbox's channel when Meta's agent covers it; an inbox that is not the workspace's is "not found". */
const findSupportedChannel = async (
  request: Pick<MetaBusinessAgentRequest, "workspaceId" | "inboxId">,
) => {
  const inbox = await inboxService.find({
    where: { id: request.inboxId, workspaceId: request.workspaceId },
  })
  if (!inbox) {
    throw notFoundException("Inbox not found")
  }
  return parseMetaBusinessAgentChannel(inbox.channel)
}

const resolveChannelTarget = (
  request: Pick<MetaBusinessAgentRequest, "workspaceId" | "inboxId">,
  channel: MetaBusinessAgentChannel,
): Promise<MetaBusinessAgentTarget | null> =>
  META_BUSINESS_AGENT_ADAPTERS[channel].resolveTarget({
    workspaceId: request.workspaceId,
    inboxId: request.inboxId,
  })

/**
 * The number behind an inbox, `null` once its integration is gone (a
 * disconnected channel). A channel Meta's agent does not cover is "not found".
 */
export const findTarget = async (
  request: Pick<MetaBusinessAgentRequest, "workspaceId" | "inboxId">,
): Promise<MetaBusinessAgentTarget | null> => {
  const channel = await findSupportedChannel(request)
  if (!channel) {
    throw notFoundException("Inbox not found")
  }
  return await resolveChannelTarget(request, channel)
}

/**
 * The number behind an inbox. An inbox that is not the workspace's, or a
 * supported channel without its integration row, is "not found"; a channel Meta's
 * agent does not cover is reported as unsupported so `get` can say so.
 */
export const lookupTarget = async (
  request: Pick<MetaBusinessAgentRequest, "workspaceId" | "inboxId">,
): Promise<TargetLookup> => {
  const channel = await findSupportedChannel(request)
  if (!channel) {
    return { kind: "unsupported" }
  }
  const target = await resolveChannelTarget(request, channel)
  if (!target) {
    throw notFoundException("Inbox not found")
  }
  return { kind: "supported", target }
}

/** A target for an operation that only makes sense on a supported channel. */
export const requireTarget = async (
  request: Pick<MetaBusinessAgentRequest, "workspaceId" | "inboxId">,
): Promise<MetaBusinessAgentTarget> => {
  const target = await findTarget(request)
  if (!target) {
    throw notFoundException("Inbox not found")
  }
  return target
}

export const supportsStoreConnection = (
  target: MetaBusinessAgentTarget,
): boolean =>
  META_BUSINESS_AGENT_CHANNEL_POLICIES[target.channel].supportsStoreConnection

type LockSpec = {
  key: string
  timeoutInSeconds: number
  retryTimeoutInSeconds: number
}

const lockKey = (inboxId: string, name: string) =>
  `meta-business-agent:${inboxId}:${name}`

/**
 * One lock per kind of change to a number's agent. The store connection's
 * budget covers its longest path (about ten Meta calls of up to 15 s plus the 35 s tool run; the lock renews itself while the work runs);
 * every step is also its own compare-and-set stage, so resuming after a lock
 * expiry is safe. A test message never waits: a second one on the same chat is
 * "busy".
 */
export const META_BUSINESS_AGENT_LOCKS = {
  rollout: (inboxId: string): LockSpec => ({
    key: lockKey(inboxId, "rollout"),
    timeoutInSeconds: 30,
    retryTimeoutInSeconds: 5,
  }),
  knowledge: (inboxId: string): LockSpec => ({
    key: lockKey(inboxId, "knowledge"),
    timeoutInSeconds: 30,
    retryTimeoutInSeconds: 5,
  }),
  storeConnection: (inboxId: string): LockSpec => ({
    key: lockKey(inboxId, "store-connection"),
    timeoutInSeconds: 180,
    retryTimeoutInSeconds: 5,
  }),
  testMessage: (
    inboxId: string,
    conversationId: string | undefined,
  ): LockSpec => ({
    key: lockKey(inboxId, `test:${conversationId ?? "new"}`),
    timeoutInSeconds: 90,
    retryTimeoutInSeconds: 0,
  }),
  overviewLoad: (inboxId: string): LockSpec => ({
    key: lockKey(inboxId, "overview-load"),
    timeoutInSeconds: 20,
    retryTimeoutInSeconds: 20,
  }),
} as const

/** Runs `fn` while holding the lock; a lock that could not be taken is "busy". */
export const runLocked = async <TResult>(
  lock: LockSpec,
  fn: () => Promise<TResult>,
): Promise<TResult> => {
  try {
    return await distributedLock.runExclusive({ ...lock, fn })
  } catch (error) {
    if (isLockAcquisitionError(error, lock.key)) {
      throw metaBusinessAgentBusyException()
    }
    throw error
  }
}

/** Runs the Meta calls of one operation; a Meta failure leaves as the named error. */
export const callMeta = async <TResult>(
  operation: MetaBusinessAgentOperation,
  fn: () => Promise<TResult>,
): Promise<TResult> => {
  try {
    return await fn()
  } catch (error) {
    throw mapMetaBusinessAgentFailure(error, operation)
  }
}

/** A locked write: the lock, then the Meta calls with their failures mapped. */
export const runLockedWrite = <TResult>(
  lock: LockSpec,
  operation: MetaBusinessAgentOperation,
  fn: () => Promise<TResult>,
): Promise<TResult> => runLocked(lock, () => callMeta(operation, fn))

export const overviewCacheKey = (inboxId: string) =>
  `meta-business-agent:overview:${inboxId}`
/** The status alone, cached for hot paths so they never pay for the knowledge reads (same tag, so a write drops it). */
export const statusCacheKey = (inboxId: string) =>
  `meta-business-agent:status:${inboxId}`
/** A failed overview load, remembered briefly (same tag, so a write drops it): a failing Meta must not cost one timeout per message. */
export const overviewUnknownCacheKey = (inboxId: string) =>
  `meta-business-agent:overview-unknown:${inboxId}`
export const overviewCacheTag = (inboxId: string) =>
  `meta-business-agent:${inboxId}`

/**
 * Drops the number's cached overview after a write. It takes the overview-load
 * lock first: a load that read Meta before the write may still be running, and
 * would otherwise store its stale answer right after the invalidation. If the
 * lock cannot be taken it falls back to a plain invalidation. The write is
 * already done: a cache outage must not fail it (the entry expires within 30 s).
 */
export const invalidateOverview = async (inboxId: string): Promise<void> => {
  const tags = [overviewCacheTag(inboxId)]
  try {
    await runLocked(META_BUSINESS_AGENT_LOCKS.overviewLoad(inboxId), () =>
      invalidateCacheByTags(tags),
    )
    return
  } catch (err) {
    logger.warn(
      { err, inboxId },
      "Meta Business Agent cache invalidation under the load lock failed; invalidating without it",
    )
  }
  try {
    await invalidateCacheByTags(tags)
  } catch (err) {
    logger.warn(
      { err, inboxId },
      "Meta Business Agent cache invalidation failed",
    )
  }
}
