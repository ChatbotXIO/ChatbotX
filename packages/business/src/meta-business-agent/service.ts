import type { AgentSettingsPatch } from "@chatbotx.io/integration-meta-business-agent"
import { withCache } from "@chatbotx.io/redis"
import { ChatbotXException } from "../errors"
import { externalAgentConnectorService } from "../external-agent-connector/service"
import { logger } from "../logger"
import {
  type Audience,
  metaBusinessAgentAudienceOperations,
  putSettings,
  toMetaAudience,
} from "./audience"
import { metaBusinessAgentBehaviourOperations } from "./behaviour"
import { metaBusinessAgentBudgetOperations } from "./budget"
import { metaBusinessAgentConnectorCredentialOperations } from "./connector-credentials"
import { metaBusinessAgentConnectorLogOperations } from "./connector-logs"
import { metaBusinessAgentConnectorToolOperations } from "./connector-tools"
import { metaBusinessAgentConnectorOperations } from "./connectors"
import {
  isMetaBusinessAgentFailure,
  META_BUSINESS_AGENT_ERROR_CODES,
  type MetaBusinessAgentFailure,
  rejectionAsPaymentRequired,
} from "./errors"
import { metaBusinessAgentKnowledgeOperations } from "./knowledge"
import { metaBusinessAgentKnowledgeFileOperations } from "./knowledge-files"
import { metaBusinessAgentKnowledgeSourceOperations } from "./knowledge-sources"
import { metaBusinessAgentNoReplyOperations } from "./no-reply-seen"
import {
  callMeta,
  invalidateOverview,
  lookupTarget,
  META_BUSINESS_AGENT_LOCKS,
  type MetaBusinessAgentRequest,
  overviewCacheKey,
  overviewCacheOptions,
  overviewUnknownCacheKey,
  peekCache,
  requireTarget,
  runAfterRolloutChanged,
  runLocked,
  runLockedWrite,
  statusCacheKey,
} from "./runtime"
import {
  type AgentDisablement,
  type AgentLiveness,
  type AgentOverview,
  type AgentStatus,
  type TestReply,
  toBusinessInfo,
  toInstruction,
  toStoreConnection,
  toTestReply,
} from "./schema"
import { metaBusinessAgentSetupSummaryOperations } from "./setup-summary"
import {
  type AgentProbe,
  AUDIENCE_READING_BY_STATUS,
  type AudienceReading,
  type BlockedProbe,
  buildAgentChecklist,
  DISABLEMENT_BY_STATUS,
  LIVENESS_BY_STATUS,
  readSettings,
  resolveAgentStatus,
  settingsForTarget,
} from "./status"
import {
  enqueueCleanupIfOverdue,
  metaBusinessAgentStoreConnectionOperations,
} from "./store-connection"
import type { MetaBusinessAgentTarget } from "./target"
import {
  metaBusinessAgentTestStepOperations,
  recordTestConversation,
} from "./test-steps"

const ENABLE_PATCH = {
  rollout: { enabled: true },
} as const satisfies AgentSettingsPatch
const DISABLE_PATCH = {
  rollout: { enabled: false },
} as const satisfies AgentSettingsPatch

/** Meta failures that are an answer about the number (shown as a status), not an error. */
const BLOCKED_STATUS_BY_FAILURE: Partial<
  Record<MetaBusinessAgentFailure["code"], BlockedProbe["status"]>
> = {
  termsRequired: "termsRequired",
  noAccess: "noAccess",
}

export type SendTestMessageRequest = MetaBusinessAgentRequest & {
  message: string
  /** The previous answer's id, to continue the same test chat. */
  conversationId?: string
}

/** The first Meta calls: is the number eligible, and does it have an agent. */
const probeNumber = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
): Promise<AgentProbe> => {
  try {
    const eligibility = await request.gateway.getEligibility(target)
    if (!eligibility.is_eligible) {
      return {
        kind: "ineligible",
        reason: eligibility.ineligibility_reason ?? null,
      }
    }
    const settings = settingsForTarget(
      await request.gateway.getSettings(target),
      target,
    )
    return settings ? { kind: "configured", settings } : { kind: "notSetUp" }
  } catch (error) {
    const blocked = isMetaBusinessAgentFailure(error)
      ? BLOCKED_STATUS_BY_FAILURE[error.code]
      : undefined
    if (!blocked) {
      throw error
    }
    return { kind: "blocked", status: blocked }
  }
}

/** Two Meta calls at most: eligibility and settings. */
const loadStatusOnly = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
): Promise<AgentStatus> =>
  resolveAgentStatus(await probeNumber(request, target)).status

/** At most five Meta calls: eligibility, settings, then FAQs, skills and business info in parallel. */
const loadOverview = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
): Promise<AgentOverview> => {
  const probe = await probeNumber(request, target)
  const { status, unavailableReason } = resolveAgentStatus(probe)
  const checkedAt = new Date()
  if (probe.kind !== "configured") {
    return { status, unavailableReason, checklist: null, checkedAt }
  }
  const [businessInfo, faqs, skills, connector] = await Promise.all([
    request.gateway.getBusinessInfo(target),
    request.gateway.listFaqs(target),
    request.gateway.listSkills(target),
    externalAgentConnectorService.getByInbox({
      workspaceId: request.workspaceId,
      inboxId: request.inboxId,
      provider: "metaBusinessAgent",
    }),
  ])
  // The UI reads only this overview, so a stuck row heals from here (cache miss only).
  await enqueueCleanupIfOverdue(connector)
  return {
    status,
    unavailableReason,
    checklist: buildAgentChecklist({
      businessInfo: toBusinessInfo(businessInfo),
      faqCount: faqs.length,
      instructions: skills.map(toInstruction),
      storeConnection: toStoreConnection(connector),
    }),
    checkedAt,
  }
}

/** Loads the overview from Meta and stores it; call it inside the overview lock. */
const loadOverviewIntoCache = (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  options: ReturnType<typeof overviewCacheOptions>,
): Promise<AgentOverview> =>
  withCache(
    overviewCacheKey(request.inboxId),
    () => callMeta("read", () => loadOverview(request, target)),
    options,
  )

/**
 * The overview, cached for 30 s. `withCache` does not coalesce concurrent
 * misses, so a miss takes a lock and re-checks the cache inside it: a burst of
 * callers produces one Meta sequence. The result is stored INSIDE the lock, so
 * `invalidateOverview` (which takes the same lock) cannot run between a load's
 * Meta reads and its cache write and leave a stale entry behind.
 */
const readCachedOverview = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
): Promise<AgentOverview> => {
  const cacheOptions = overviewCacheOptions(request.inboxId)
  const cached = await peekCache<AgentOverview>(
    overviewCacheKey(request.inboxId),
    cacheOptions,
  )
  if (cached) {
    return cached
  }
  return await runLocked(
    META_BUSINESS_AGENT_LOCKS.overviewLoad(request.inboxId),
    () => loadOverviewIntoCache(request, target, cacheOptions),
  )
}

const getOverview = async (
  request: MetaBusinessAgentRequest,
): Promise<AgentOverview> => {
  const lookup = await lookupTarget(request)
  if (lookup.kind === "unsupported") {
    return {
      ...resolveAgentStatus({ kind: "blocked", status: "notSupported" }),
      checklist: null,
      checkedAt: new Date(),
    }
  }
  return await readCachedOverview(request, lookup.target)
}

/** Creates the agent (Meta's onboarding is idempotent) and returns the new overview. */
const setup = async (
  request: MetaBusinessAgentRequest,
): Promise<AgentOverview> => {
  const target = await requireTarget(request)
  try {
    await runLockedWrite(
      META_BUSINESS_AGENT_LOCKS.settings(request.inboxId),
      "write",
      () => request.gateway.onboardAgent(target),
    )
  } finally {
    await invalidateOverview(request.inboxId)
  }
  return await getOverview(request)
}

/**
 * Switches the rollout, then lets the channel refresh its own bookkeeping
 * (WhatsApp re-reads its routing roles). That refresh failing is logged only:
 * the switch already happened at Meta. `beforeSwitch` runs first, under the same
 * lock.
 */
const changeRollout = async (
  request: MetaBusinessAgentRequest,
  patch: AgentSettingsPatch,
  beforeSwitch?: (target: MetaBusinessAgentTarget) => Promise<void>,
): Promise<AgentOverview> => {
  const target = await requireTarget(request)
  try {
    await runLockedWrite(
      META_BUSINESS_AGENT_LOCKS.settings(request.inboxId),
      "rollout",
      async () => {
        await beforeSwitch?.(target)
        await request.gateway.updateSettings(target, patch)
        await runAfterRolloutChanged(request, target)
      },
    )
  } finally {
    await invalidateOverview(request.inboxId)
  }
  return await getOverview(request)
}

export type EnableRequest = MetaBusinessAgentRequest & {
  /** Omitted keeps the audience the number has now. */
  audience?: Audience
}

/**
 * The audience is set (an unknown outcome is settled by reading it back, see
 * `putSettings`) before the rollout is switched on, all under the settings lock,
 * so a number never goes live for an audience that was not confirmed. Without one the current audience is kept.
 */
const enable = (request: EnableRequest) => {
  // Set under the settings lock: only an "everyone" audience needs a payment method.
  let isForEveryone = false
  const turnOn = () =>
    changeRollout(request, ENABLE_PATCH, async (target) => {
      const everyone = toMetaAudience("everyone")
      if (!request.audience) {
        isForEveryone =
          (await readSettings(request, target)).ai_audience === everyone
        return
      }
      const wanted = toMetaAudience(request.audience)
      isForEveryone = wanted === everyone
      await putSettings(
        request,
        target,
        { ai_audience: wanted },
        (reported) => reported.ai_audience === wanted,
      )
    })
  return rejectionAsPaymentRequired(turnOn, () => isForEveryone)
}

const disable = (request: MetaBusinessAgentRequest) =>
  changeRollout(request, DISABLE_PATCH)

/** Changes who the AI answers, then returns the overview as Meta now reports it. */
const updateAudience = async (
  request: MetaBusinessAgentRequest,
  audience: Audience,
): Promise<AgentOverview> => {
  const change = () =>
    metaBusinessAgentAudienceOperations.changeAudience(request, audience)
  await (audience === "everyone"
    ? rejectionAsPaymentRequired(change)
    : change())
  return await getOverview(request)
}

/**
 * How long a hot-path read waits for a load already in flight. The waiter then
 * reads the freshly cached answer, so a burst right after a switch or on a cache
 * expiry makes one Meta sequence and every caller gets the real status (a "busy
 * means unknown" would drop a take-back with no retry).
 */
const HOT_PATH_LOCK_WAIT_SECONDS = 5

/**
 * The agent's status for a hot path, where an unknown answer is as good as no
 * answer: the cached overview (when the UI already loaded it), the status cache
 * and the failure marker are read without a lock, before any query; a miss
 * resolves the number and loads ONLY the status (eligibility and settings, never
 * the FAQ, skill, business-info or connector reads) under the single-flight
 * lock, where the marker is checked again so callers queued behind a failed load
 * never each call Meta (an outage costs about one load per inbox per overview
 * TTL). The marker is written INSIDE the lock so a write's invalidation (queued
 * on the same lock) always runs after it and drops it. Never a guess: any error or
 * a lock that stayed busy is `null`; an unsupported number is `"notSupported"`.
 * The UI/API `get` keeps its own behaviour.
 */
const readStatusOnHotPath = async (
  request: MetaBusinessAgentRequest,
): Promise<AgentStatus | null> => {
  const cacheOptions = overviewCacheOptions(request.inboxId)
  const overviewKey = overviewCacheKey(request.inboxId)
  const statusKey = statusCacheKey(request.inboxId)
  const unknownKey = overviewUnknownCacheKey(request.inboxId)
  const isFailureRemembered = async (): Promise<boolean> =>
    Boolean(await peekCache<boolean>(unknownKey, cacheOptions))
  const peekStatus = async (): Promise<AgentStatus | null> =>
    (await peekCache<AgentOverview>(overviewKey, cacheOptions))?.status ??
    (await peekCache<AgentStatus>(statusKey, cacheOptions))
  // Resolves the inbox and loads the status alone (no knowledge reads); a failure leaves the marker behind.
  const loadStatus = async (): Promise<AgentStatus> => {
    const lookup = await lookupTarget(request)
    if (lookup.kind === "unsupported") {
      return "notSupported"
    }
    return await withCache(
      statusKey,
      () => callMeta("read", () => loadStatusOnly(request, lookup.target)),
      cacheOptions,
    )
  }
  const loadUnderLock = async (): Promise<AgentStatus | null> => {
    // A load that failed while this caller waited: its marker, not Meta, answers.
    if (await isFailureRemembered()) {
      return null
    }
    try {
      return (await peekStatus()) ?? (await loadStatus())
    } catch (error) {
      await withCache<boolean>(
        unknownKey,
        () => Promise.resolve(true),
        cacheOptions,
      )
      throw error
    }
  }
  try {
    const cached = await peekStatus()
    if (cached) {
      return cached
    }
    if (await isFailureRemembered()) {
      return null
    }
    // Both keys depend only on the inbox id, so a hit costs no query. The inbox
    // is resolved (and scoped to its workspace) inside the lock, after the cache
    // and the marker were read again, so a burst on a cold cache costs one lookup.
    const lock = META_BUSINESS_AGENT_LOCKS.overviewLoad(request.inboxId)
    return await runLocked(
      { ...lock, retryTimeoutInSeconds: HOT_PATH_LOCK_WAIT_SECONDS },
      loadUnderLock,
    )
  } catch (err) {
    // A load already in flight is expected under load, not worth a log line.
    if (
      err instanceof ChatbotXException &&
      err.code === META_BUSINESS_AGENT_ERROR_CODES.busy
    ) {
      return null
    }
    logger.warn(
      { err, inboxId: request.inboxId },
      "Could not read the Meta Business Agent status on a hot path",
    )
    return null
  }
}

/**
 * Whether an agent exists and is switched off: the condition under which a thread
 * Meta AI still holds is taken back. Checked per customer message. `unknown` (a
 * failed or busy read, no access, terms not accepted) is told apart from
 * `notDisabled` so the take-back is deferred rather than dropped or guessed.
 */
const readDisablement = async (
  request: MetaBusinessAgentRequest,
): Promise<AgentDisablement> => {
  const status = await readStatusOnHotPath(request)
  return status === null ? "unknown" : DISABLEMENT_BY_STATUS[status]
}

/**
 * Whether the agent answers customers on this number right now (switched on for
 * everyone): Meta AI is then the responder that owns a thread, which Meta never
 * announces. Only a positively established inactive state is `notLive`; anything
 * indeterminate is `unknown`, so the caller can ask again.
 */
const readLiveness = async (
  request: MetaBusinessAgentRequest,
): Promise<AgentLiveness> => {
  const status = await readStatusOnHotPath(request)
  return status === null ? "unknown" : LIVENESS_BY_STATUS[status]
}

/**
 * Who the agent answers right now, read like the other hot-path reads (cached
 * status, no extra call). `unknown` is never acted on: a caller retries.
 */
const readAudienceNow = async (
  request: MetaBusinessAgentRequest,
): Promise<AudienceReading> => {
  const status = await readStatusOnHotPath(request)
  return status === null ? "unknown" : AUDIENCE_READING_BY_STATUS[status]
}

/**
 * One test chat turn, serialised per chat and never retried: a retry would bill and
 * answer twice. `spendBudget` runs once the inbox is known to be the workspace's
 * (a rate-limit key made from an unknown id would be a free Redis key) and before
 * anything reaches Meta; it rejects to refuse the turn.
 */
const sendTestMessage = async (
  request: SendTestMessageRequest,
  spendBudget: () => Promise<void>,
): Promise<TestReply> => {
  const target = await requireTarget(request)
  await spendBudget()
  const reply = await runLockedWrite(
    META_BUSINESS_AGENT_LOCKS.testMessage(
      request.inboxId,
      request.conversationId,
    ),
    "write",
    async () =>
      toTestReply(
        await request.gateway.sendTestMessage(target, {
          message: request.message,
          conversationId: request.conversationId,
        }),
      ),
  )
  // Only ids issued here may be read back as steps.
  await recordTestConversation(request.inboxId, reply.conversationId)
  return reply
}

/**
 * Meta's AI agent for a channel number: status and checklist, knowledge (business
 * info, FAQs, instructions, websites, files), connections and tools, the audience
 * and behaviour, usage limits, the rollout switch and test chat. Every method takes the provider gateway, so this package never imports
 * Meta's client.
 */
export const metaBusinessAgentService = {
  getOverview,
  setup,
  enable,
  disable,
  updateAudience,
  readDisablement,
  readLiveness,
  readAudienceNow,
  sendTestMessage,
  ...metaBusinessAgentAudienceOperations,
  ...metaBusinessAgentBehaviourOperations,
  ...metaBusinessAgentBudgetOperations,
  ...metaBusinessAgentConnectorCredentialOperations,
  ...metaBusinessAgentConnectorLogOperations,
  ...metaBusinessAgentConnectorOperations,
  ...metaBusinessAgentConnectorToolOperations,
  ...metaBusinessAgentKnowledgeFileOperations,
  ...metaBusinessAgentKnowledgeOperations,
  ...metaBusinessAgentKnowledgeSourceOperations,
  ...metaBusinessAgentNoReplyOperations,
  ...metaBusinessAgentSetupSummaryOperations,
  ...metaBusinessAgentStoreConnectionOperations,
  ...metaBusinessAgentTestStepOperations,
}
