import {
  canReplayAfterAutoTake,
  threadControlService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { requestThreadControlAction } from "@chatbotx.io/channel-registry/thread-control"
import {
  type ThreadRecoveryReason,
  threadControlRoles,
} from "@chatbotx.io/database/partials"
import {
  type AiAgentIdentity,
  ChannelError,
  ThreadControlTakeRefusedError,
} from "@chatbotx.io/sdk"
import {
  type AiHandoverTakeBackData,
  type AiHandoverTakeBackJobData,
  IntegrationJobAction,
  integrationQueue,
} from "@chatbotx.io/worker-config"
import { logger } from "../../lib/logger"
import { authorizeAgentOffTake } from "../../meta-business-agent/agent-off-take"
import { recoverFromSignal } from "../../meta-business-agent/recovery"
import {
  parseTakeBackChannel,
  TAKE_BACK_DUE_CHECKS,
} from "./ai-agent-take-back-due"

/** The thread version this app holds the thread at after its take. */
type TakenThread = { version: string | null }

/** Saves the job's data on the running job (BullMQ `job.updateData`), kept across its retries. */
type PersistJobData = (data: AiHandoverTakeBackJobData) => Promise<void>

type CurrentThreadState = Awaited<
  ReturnType<typeof threadControlService.resolveCurrentState>
>

type EnqueueTakeBackProps = {
  workspaceId: string
  inboxId: string
  integrationType: string
  integrationIdentifier: string
  /** The channel's owner-delivery form of the message; absent = cannot replay. */
  ownerReplayPayload: unknown
  /** How the channel names its AI agent; absent = the AI cannot be recognised. */
  aiAgentIdentity: AiAgentIdentity | undefined
  standbyCopy: {
    id: string
    conversationId: string
    contactInboxId: string
    messageType: string
    /** When the message arrived (stored copy); the evidence window of a take ends here. */
    createdAt?: Date | string
  }
}

/**
 * What the take-back still has to do for a thread:
 * - `take`: the AI agent may hold it (standby): take it, then replay;
 * - `replay`: this app already took it (an earlier message of a burst, or a
 *   retry after the take): replay only;
 * - `null`: nothing. A thread a partner holds, an idle one, or one owned for
 *   any other reason is never touched.
 */
type TakeBackStage = "take" | "replay"

/** A job queued before `aiAgentIdentity` existed carries the Messenger app id only. */
const readAiAgentIdentity = (
  data: AiHandoverTakeBackJobData,
): AiAgentIdentity =>
  "aiAgentIdentity" in data
    ? data.aiAgentIdentity
    : { kind: "appId", appId: data.aiAgentAppId }

/**
 * Messenger names the AI by an app id: a thread is the AI's when its label says
 * so, and ours to replay when we took it from that app.
 */
const resolveAppIdStage = (
  current: NonNullable<CurrentThreadState>,
  appId: string,
): TakeBackStage | null => {
  if (
    current.state === "standby" &&
    current.ownerRole === threadControlRoles.enum.ai_agent
  ) {
    return "take"
  }
  const isTakenFromAiAgent =
    current.state === "owned" &&
    current.lastEvent === "taken" &&
    current.previousOwnerAppId === appId
  return isTakenFromAiAgent ? "replay" : null
}

/**
 * WhatsApp has no reliable AI label (no API names a thread's owner): a standby
 * thread is a take CANDIDATE whatever it says, and the owner-evidence rule decides
 * right before the take (`authorizeAgentOffTake`). A replay needs OUR automatic
 * take (`threadRecovery`), whoever held the thread before it: a person's take or
 * a later handover clears it.
 */
const resolveRoleStage = (
  current: NonNullable<CurrentThreadState>,
): TakeBackStage | null => {
  if (current.state === "standby") {
    return "take"
  }
  return canReplayAfterAutoTake(current) ? "replay" : null
}

const resolveStage = (
  current: CurrentThreadState,
  identity: AiAgentIdentity,
): TakeBackStage | null => {
  if (!current) {
    return null
  }
  switch (identity.kind) {
    case "appId":
      return resolveAppIdStage(current, identity.appId)
    case "role":
      return resolveRoleStage(current)
    default: {
      const _exhaustive: never = identity
      return _exhaustive
    }
  }
}

/**
 * What a take needs beyond the stage, per identity kind. Messenger takes only
 * from a thread its label says the AI holds, with no extra rule. WhatsApp takes
 * on the owner-evidence rule (`authorizeAgentOffTake`), records the take as
 * automatic (a replay needs it), and answers Meta's refusal (a number without
 * the take role) with the recovery signal that suspends automatic takes.
 */
type TakePolicy = {
  /** Why the take is recorded as automatic; `undefined` = recorded as an ordinary take. */
  recoveryReason: ThreadRecoveryReason | undefined
  authorize: (
    data: AiHandoverTakeBackJobData,
    current: NonNullable<CurrentThreadState>,
  ) => Promise<boolean>
  /** After the channel refused the take, and the thread is not ours. */
  onRefused: (data: AiHandoverTakeBackJobData, err: unknown) => Promise<void>
}

const TAKE_POLICIES: Record<AiAgentIdentity["kind"], TakePolicy> = {
  appId: {
    recoveryReason: undefined,
    authorize: () => Promise.resolve(true),
    onRefused: () => Promise.resolve(),
  },
  role: {
    recoveryReason: "agentOff",
    authorize: (data, current) =>
      authorizeAgentOffTake({
        workspaceId: data.workspaceId,
        inboxId: data.inboxId,
        contactInboxId: data.contactInboxId,
        messageId: data.messageId,
        // Jobs queued before this field existed judge the evidence against now.
        customerMessageAt: data.customerMessageAt
          ? new Date(data.customerMessageAt)
          : new Date(),
        evidence: current.ownerEvidence,
      }),
    onRefused: async (data, err) => {
      if (err instanceof ThreadControlTakeRefusedError) {
        await recoverFromSignal("takeRefusedNoRole", data)
      }
    },
  },
}

/**
 * Meta does not redeliver the message, so the job rides out a rate limit or a
 * transient failure: 5 attempts with exponential backoff, and `removeOnFail`
 * frees the deterministic job id so a later hand-back can queue it again.
 */
const TAKE_BACK_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: "exponential", delay: 10_000 },
  removeOnFail: true,
} as const

/**
 * An unreadable AI-agent state (a Meta error, the 30 s failure marker, a busy
 * load lock) defers the take-back instead of dropping the customer's message or
 * taking on a guess: the same job is queued again, after the marker has expired,
 * up to `MAX_TAKE_BACK_DEFERRALS` times, then it stops with a warning.
 */
const TAKE_BACK_RECHECK_DELAY_MS = 45_000
const MAX_TAKE_BACK_DEFERRALS = 3

const takeBackJobId = (messageId: string): string => `ai-takeback-${messageId}`
/** One id per message and re-check, so a burst never multiplies the jobs of one message. */
const recheckJobId = (messageId: string, deferrals: number): string =>
  `${takeBackJobId(messageId)}-recheck-${deferrals}`
const replayJobId = (messageId: string): string =>
  `ai-takeback-replay-${messageId}`

/**
 * A thread-control rejection a retry cannot fix (the channel refuses the call,
 * we no longer own the thread, the contact is gone). Such a failure is logged
 * and the job completes; anything else rethrows so BullMQ retries: a rate
 * limit, a network error, and an unclassified failure such as a timeout, which
 * is neither retryable nor permanent by category. Shared by the archive release
 * and this take-back.
 */
export const isPermanentThreadControlFailure = (err: unknown): boolean =>
  (err instanceof ChannelError && err.isPermanent) ||
  err instanceof ChatbotXException

/**
 * After a customer message was stored from a standby delivery: queues the
 * take-back while the Page's AI hand-off is configured but not running and
 * either the AI agent holds the thread (take, then replay) or this app already
 * took it from the AI (replay only, so a burst of messages is all answered).
 * The cache-first AI-state check runs first, so a Page without AI hand-over
 * costs no read per message; the thread row is read only when it says the
 * agent is not answering, and an unknown state defers only when a stage applies.
 * The job re-checks both. A failure here rethrows with the message already
 * stored, so the standby job retries and queues it again under the same id.
 */
export async function enqueueAiHandoverTakeBackIfDue(
  props: EnqueueTakeBackProps,
): Promise<void> {
  const { standbyCopy, ownerReplayPayload, aiAgentIdentity } = props
  const channel = parseTakeBackChannel(props.integrationType)
  if (
    !(channel && ownerReplayPayload && aiAgentIdentity) ||
    standbyCopy.messageType !== "incoming"
  ) {
    return
  }
  // Both stages need the AI agent configured but NOT answering: a take-over by
  // a human agent also reads as "taken from the AI", and while the AI answers,
  // a message it received must not be replayed to the bot. Cache-first on both
  // channels, so a Page without AI hand-over reads nothing per message.
  const disablement = await TAKE_BACK_DUE_CHECKS[channel]({
    workspaceId: props.workspaceId,
    inboxId: props.inboxId,
  })
  if (disablement === "notDisabled") {
    return
  }
  const current = await threadControlService.resolveCurrentState({
    workspaceId: props.workspaceId,
    contactInboxId: standbyCopy.contactInboxId,
  })
  if (!(current && resolveStage(current, aiAgentIdentity))) {
    return
  }

  const data: AiHandoverTakeBackData = {
    workspaceId: props.workspaceId,
    inboxId: props.inboxId,
    integrationType: props.integrationType,
    integrationIdentifier: props.integrationIdentifier,
    contactInboxId: standbyCopy.contactInboxId,
    conversationId: standbyCopy.conversationId,
    messageId: standbyCopy.id,
    aiAgentIdentity,
    // Rolling deploy: an old consumer reads the app id (see the type).
    ...(aiAgentIdentity.kind === "appId"
      ? { aiAgentAppId: aiAgentIdentity.appId }
      : {}),
    threadControlUpdatedAt:
      current.threadControlUpdatedAt?.toISOString() ?? null,
    ownerReplayPayload,
    ...(standbyCopy.createdAt
      ? { customerMessageAt: new Date(standbyCopy.createdAt).toISOString() }
      : {}),
  }
  if (disablement === "unknown") {
    await deferTakeBack(data)
    return
  }
  await integrationQueue.add(
    IntegrationJobAction.aiHandoverTakeBack,
    { type: IntegrationJobAction.aiHandoverTakeBack, data },
    { ...TAKE_BACK_JOB_OPTIONS, jobId: takeBackJobId(standbyCopy.id) },
  )
}

/** Queues the take-back again to ask later, or stops once the re-checks are spent. */
const deferTakeBack = async (
  data: AiHandoverTakeBackJobData,
): Promise<void> => {
  const deferrals = (data.deferrals ?? 0) + 1
  if (deferrals > MAX_TAKE_BACK_DEFERRALS) {
    logger.warn(
      { contactInboxId: data.contactInboxId, messageId: data.messageId },
      "AI take-back stopped: the AI agent's state stayed unreadable",
    )
    return
  }
  await integrationQueue.add(
    IntegrationJobAction.aiHandoverTakeBack,
    {
      type: IntegrationJobAction.aiHandoverTakeBack,
      data: { ...data, deferrals },
    },
    {
      ...TAKE_BACK_JOB_OPTIONS,
      jobId: recheckJobId(data.messageId, deferrals),
      delay: TAKE_BACK_RECHECK_DELAY_MS,
    },
  )
}

type OwnerReplay = {
  integrationType: string
  integrationIdentifier: string
  /** The stored standby copy's id: names the replay job, so a message replays once. */
  messageId: string
  payload: unknown
}

/**
 * Replays a customer message as a regular (owner) delivery, so the bot answers
 * it once the thread is ours. Shared by the agent-off take-back and the
 * test-only reply watch (one id per message: the two never replay it twice).
 */
export const enqueueOwnerReplay = async (
  replay: OwnerReplay,
): Promise<void> => {
  await integrationQueue.add(
    IntegrationJobAction.incomingMessage,
    {
      type: IntegrationJobAction.incomingMessage,
      data: {
        integrationType: replay.integrationType,
        integrationIdentifier: replay.integrationIdentifier,
        payload: replay.payload,
      },
    },
    { jobId: replayJobId(replay.messageId) },
  )
}

const replayAsOwnerDelivery = (
  data: AiHandoverTakeBackJobData,
): Promise<void> =>
  enqueueOwnerReplay({
    integrationType: data.integrationType,
    integrationIdentifier: data.integrationIdentifier,
    messageId: data.messageId,
    payload: data.ownerReplayPayload,
  })

const readCurrent = (
  data: AiHandoverTakeBackJobData,
): Promise<CurrentThreadState> =>
  threadControlService.resolveCurrentState({
    workspaceId: data.workspaceId,
    contactInboxId: data.contactInboxId,
  })

/**
 * Takes the thread at the version the job was queued for. Resolves the thread
 * version (`threadControlUpdatedAt`, ISO) this app now holds it at, or `null`
 * when it does not. The policy of the identity may refuse first (a clear other
 * owner, or a routing state that cannot take). A newer event (the AI handing
 * back, a partner taking over) wins and nothing is taken. A refusal a retry
 * cannot fix resolves `null`, except when a concurrent take of the same burst
 * already got us the thread: then it is ours and the message must still be
 * replayed. A retryable channel error rethrows so the job retries.
 */
const takeThread = async (
  data: AiHandoverTakeBackJobData,
  identity: AiAgentIdentity,
  current: NonNullable<CurrentThreadState>,
): Promise<TakenThread | null> => {
  const policy = TAKE_POLICIES[identity.kind]
  if (!(await policy.authorize(data, current))) {
    return null
  }
  try {
    const snapshot = await requestThreadControlAction({
      workspaceId: data.workspaceId,
      contactInboxId: data.contactInboxId,
      conversationId: data.conversationId,
      action: "take",
      // Re-checked inside requestAction before the channel call.
      expectedThreadControlUpdatedAt: data.threadControlUpdatedAt
        ? new Date(data.threadControlUpdatedAt)
        : null,
      ...(policy.recoveryReason
        ? { recoveryReason: policy.recoveryReason }
        : {}),
    })
    // Owned through OUR take. An owned snapshot from anything else (the AI
    // handing the thread back between the read and the take, whose hand-back
    // response answers the customer) is a newer event that wins: no replay.
    return snapshot.threadControlState === "owned" &&
      snapshot.threadControlLastEvent === "taken"
      ? { version: snapshot.threadControlUpdatedAt?.toISOString() ?? null }
      : null
  } catch (err) {
    if (!isPermanentThreadControlFailure(err)) {
      throw err
    }
    const latest = await readCurrent(data)
    if (resolveStage(latest, identity) === "replay") {
      return { version: latest?.threadControlUpdatedAt?.toISOString() ?? null }
    }
    await policy.onRefused(data, err)
    logger.warn(
      { err, contactInboxId: data.contactInboxId },
      "AI take-back was refused; the AI keeps the thread and the bot stays silent",
    )
    return null
  }
}

/**
 * Whether a replay must confirm the AI agent is off first (unless the job
 * already confirmed this thread version). A role identity (WhatsApp) cannot tell
 * the AI's hand-back from a human's take by an app id, so EVERY unconfirmed
 * role-job replay re-checks; a Messenger (appId) replay trusts our own earlier
 * take unless the job was deferred on an unreadable AI state.
 */
const replayNeedsConfirmation = (
  data: AiHandoverTakeBackJobData,
  identity: AiAgentIdentity,
): boolean => identity.kind === "role" || (data.deferrals ?? 0) > 0

/**
 * Replays the message. A job whose replay needs confirmation first records the
 * thread version its disable confirmation (or its own take) covers, so its
 * retry (the enqueue failed) skips the re-check only while the thread is still
 * at that very version: a later event, such as a human's take, is another
 * version and is confirmed again.
 */
const finishReplay = async (
  data: AiHandoverTakeBackJobData,
  identity: AiAgentIdentity,
  threadVersion: string | null,
  persistJobData: PersistJobData | undefined,
): Promise<void> => {
  if (
    replayNeedsConfirmation(data, identity) &&
    threadVersion &&
    data.confirmedThreadVersion !== threadVersion
  ) {
    await persistJobData?.({ ...data, confirmedThreadVersion: threadVersion })
  }
  await replayAsOwnerDelivery(data)
}

/**
 * `aiHandoverTakeBack` job: takes the thread back from the AI agent and has the
 * bot answer the customer's message. The thread is re-read here:
 * - already taken by us from the AI (an earlier message of the burst, or a retry
 *   after the take): replay only. A job deferred on an unreadable AI state, and
 *   every WhatsApp role-identity job, first confirms the agent is off again
 *   unless `confirmedThreadVersion` matches the thread's current version; the
 *   replay's one-time promotion claim makes the automation run exactly once;
 * - the AI agent still holds it: take it, but only while the AI automation is
 *   still not running, then replay (a newer event wins and nothing is replayed);
 * - anything else: nothing. A thread another app holds is never taken.
 */
export async function runAiHandoverTakeBack(
  data: AiHandoverTakeBackJobData,
  /** The running job's saver; absent outside a queue job (nothing to persist). */
  persistJobData?: PersistJobData,
): Promise<void> {
  const channel = parseTakeBackChannel(data.integrationType)
  if (!channel) {
    return
  }
  const current = await readCurrent(data)
  const identity = readAiAgentIdentity(data)
  const stage = resolveStage(current, identity)

  if (stage === null) {
    logger.info(
      { contactInboxId: data.contactInboxId },
      "AI take-back skipped: the AI agent no longer holds the thread",
    )
    return
  }

  // A take always confirms the AI is off. A Messenger (appId) replay trusts our
  // own earlier take UNLESS the job was deferred on an unreadable AI state. A
  // role-identity replay is confirmed first, deferred or not (the due check is
  // a cached read): unknown defers again (bounded), notDisabled stops. Either skips
  // the check only while the thread is still at the version this job already
  // confirmed or took at (`confirmedThreadVersion`).
  const threadVersion = current?.threadControlUpdatedAt?.toISOString() ?? null
  const isConfirmedVersion =
    threadVersion !== null && data.confirmedThreadVersion === threadVersion
  const needsDisableCheck =
    stage === "take" ||
    (replayNeedsConfirmation(data, identity) && !isConfirmedVersion)
  if (needsDisableCheck) {
    const disablement = await TAKE_BACK_DUE_CHECKS[channel]({
      workspaceId: data.workspaceId,
      inboxId: data.inboxId,
    })
    if (disablement === "unknown") {
      await deferTakeBack(data)
      return
    }
    if (disablement === "notDisabled") {
      logger.info(
        { contactInboxId: data.contactInboxId },
        "AI take-back skipped: the AI agent is answering or not configured",
      )
      return
    }
  }
  if (stage === "replay") {
    await finishReplay(data, identity, threadVersion, persistJobData)
    return
  }
  // `stage === "take"` implies a current state (resolveStage returned non-null).
  const taken = current ? await takeThread(data, identity, current) : null
  if (taken) {
    await finishReplay(data, identity, taken.version, persistJobData)
  }
}
