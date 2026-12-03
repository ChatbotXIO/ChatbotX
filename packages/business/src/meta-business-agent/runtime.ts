import {
  distributedLock,
  invalidateCacheByTags,
  isLockAcquisitionError,
  withCache,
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

/**
 * Schedules the background clear of owner labels that were only inferred while
 * the agent answered everyone (a deduplicated job per inbox, run by the worker).
 * Injected so the request path never does the clearing itself.
 */
type ScheduleInferredOwnerLabelClear = (input: {
  workspaceId: string
  inboxId: string
}) => Promise<void>

/** Who is asking about which number, and the provider calls to use. */
export type MetaBusinessAgentRequest = {
  workspaceId: string
  inboxId: string
  gateway: MetaBusinessAgentGateway
  /** Absent where nothing changes the audience (workers, reads): the clear is then not scheduled. */
  scheduleInferredOwnerLabelClear?: ScheduleInferredOwnerLabelClear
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
 * One lock per kind of change to a number's agent. `settings` guards every
 * settings PUT (rollout, audience, behaviour) and the test-number list;
 * `connectors` guards every connection and tool change and is the store
 * connection's lock too (one lock, so no ordering problem). The store connection's
 * budget covers its longest path (about ten Meta calls of up to 15 s plus the 35 s tool run; the lock renews itself while the work runs);
 * every step is also its own compare-and-set stage, so resuming after a lock
 * expiry is safe. A test message never waits: a second one on the same chat is
 * "busy".
 */
export const META_BUSINESS_AGENT_LOCKS = {
  settings: (inboxId: string): LockSpec => ({
    key: lockKey(inboxId, "rollout"),
    timeoutInSeconds: 30,
    retryTimeoutInSeconds: 5,
  }),
  knowledge: (inboxId: string): LockSpec => ({
    key: lockKey(inboxId, "knowledge"),
    timeoutInSeconds: 30,
    retryTimeoutInSeconds: 5,
  }),
  connectors: (inboxId: string): LockSpec => ({
    key: lockKey(inboxId, "store-connection"),
    timeoutInSeconds: 180,
    retryTimeoutInSeconds: 5,
  }),
  /** Budgets belong to the portfolio, which every number of the business shares. */
  budget: (portfolioId: string): LockSpec => ({
    key: `meta-business-agent:budget:${portfolioId}`,
    timeoutInSeconds: 30,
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
  /**
   * One inline roles refresh per number at a time. Every take decision on a
   * stale snapshot would otherwise start its own (up to 10 s) Meta call; a
   * waiter holds on for the holder's refresh and then reuses what it stored.
   */
  routingRefresh: (inboxId: string): LockSpec => ({
    key: lockKey(inboxId, "routing-refresh"),
    timeoutInSeconds: 30,
    retryTimeoutInSeconds: 15,
  }),
  /** The test-number list load: apart from `overviewLoad`, so a slow status load never turns arriving customers into "unknown". */
  allowlistLoad: (inboxId: string): LockSpec => ({
    key: lockKey(inboxId, "allowlist-load"),
    timeoutInSeconds: 20,
    retryTimeoutInSeconds: 20,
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

/**
 * `callMeta` for an operation that sends a secret (a connector's credentials, a
 * certificate key, a tool run input): a failure keeps only its status, code and
 * trace id, so nothing Meta echoed can reach a log or an error.
 */
export const callMetaRedacted = async <TResult>(
  operation: MetaBusinessAgentOperation,
  fn: () => Promise<TResult>,
): Promise<TResult> => {
  try {
    return await fn()
  } catch (error) {
    throw mapMetaBusinessAgentFailure(error, operation, { redact: true })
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
/** The number's test list (same tag, so an add, a remove or an audience change drops it). */
export const allowlistCacheKey = (inboxId: string) =>
  `meta-business-agent:allowlist:${inboxId}`
/** Remembers that the test list could not be read (same tag, so a write drops it). */
export const allowlistFailureCacheKey = (inboxId: string) =>
  `meta-business-agent:allowlist-failed:${inboxId}`
export const overviewCacheTag = (inboxId: string) =>
  `meta-business-agent:${inboxId}`
/** The optional-setup summary (same tag, so a write drops it). */
export const setupSummaryCacheKey = (inboxId: string) =>
  `meta-business-agent:setup-summary:${inboxId}`
/** The business portfolio behind a number (same tag). */
export const portfolioCacheKey = (inboxId: string) =>
  `meta-business-agent:portfolio:${inboxId}`

/** Short enough that a change made in Meta's console shows up soon; writes drop it at once. */
const OVERVIEW_CACHE_TTL_SECONDS = 30

export const overviewCacheOptions = (inboxId: string) => ({
  ttl: OVERVIEW_CACHE_TTL_SECONDS,
  tags: [overviewCacheTag(inboxId)],
})

export type OverviewCacheOptions = ReturnType<typeof overviewCacheOptions>

/** `withCache` never stores a null result, so a null loader is a lock-free read. */
export const peekCache = <T>(
  key: string,
  options: OverviewCacheOptions,
): Promise<T | null> =>
  withCache<T | null>(key, () => Promise.resolve(null), options)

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
    // Both loaders' locks: a load that read before the write must not store after it.
    await runLocked(META_BUSINESS_AGENT_LOCKS.overviewLoad(inboxId), () =>
      runLocked(META_BUSINESS_AGENT_LOCKS.allowlistLoad(inboxId), () =>
        invalidateCacheByTags(tags),
      ),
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

/**
 * Lets the channel refresh its own bookkeeping after the rollout or audience
 * changed (WhatsApp re-reads its routing roles). A failure is logged only: the
 * change already happened at Meta.
 */
export const runAfterRolloutChanged = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
): Promise<void> => {
  try {
    await request.gateway.afterRolloutChanged(target)
  } catch (err) {
    logger.warn(
      { err, inboxId: request.inboxId },
      "Meta Business Agent post-rollout sync failed",
    )
  }
}
