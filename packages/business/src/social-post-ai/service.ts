import { socialPostRepository } from "@chatbotx.io/database/repositories"
import { casStore, distributedStore } from "@chatbotx.io/redis"
import { postAiLimits } from "@chatbotx.io/utils/post-ai-limits"
import type { SocialProvider } from "@chatbotx.io/utils/social-account"
import { ChatbotXException, validationException } from "../errors"
import { logger } from "../logger"
import { requestHash } from "../social-post/hash"
import {
  clampToLimits,
  type ProviderTextLimit,
  postTextLimitsFor,
  shortestLimit,
  stripControlCharacters,
} from "./text-limits"

/** A finished call (result or provider failure) is replayed for this long. */
export const POST_AI_REPLAY_TTL_SECONDS = 600
/** Longer than the provider call's own abort, so a live call never loses its claim. */
export const POST_AI_INFLIGHT_TTL_SECONDS = 30
/** How long the in-flight claims outlive the run's own deadline. */
export const POST_AI_INFLIGHT_MARGIN_SECONDS = 10

const MINUTE_SECONDS = 60
const DAY_SECONDS = 86_400

export type PostAiFailureCode =
  | "creditsExhausted"
  | "emptyOutput"
  | "integrationUnavailable"
  | "providerError"
  | "rateLimited"
  | "timeout"

/**
 * The failures a repeat of the same call replays for 10 minutes: the provider
 * may have charged for them (it timed out, answered an error, or answered
 * nothing), so a repeat must not pay again. Every other failure is not
 * remembered: `integrationUnavailable` (the key is rejected, no credit) and
 * `rateLimited` charged nothing and the seller can fix the cause, so the same
 * call must reach the provider again once they have.
 */
const REPLAYED_FAILURE_CODES: ReadonlySet<PostAiFailureCode> = new Set([
  "emptyOutput",
  "providerError",
  "timeout",
])

/** What the model produced: one or more texts, or (mode `hashtags`) only tags. */
export type PostAiDraft = {
  hashtags?: string[]
  variants: { provider?: SocialProvider | null; text: string }[]
}

export type PostAiVariant = {
  /** The limit this text was cut to, or `null` when its network documents none. */
  limit: number | null
  /** Set for a per-network version. */
  provider: SocialProvider | null
  text: string
  truncated: boolean
}

export type PostAiResult = {
  /** Tags only for mode `hashtags`. */
  hashtags: string[]
  /** The limit the text was cut to, or `null` when no network documents one. */
  limit: number | null
  /** The first variant's text (kept for callers that read one suggestion). */
  text: string
  /** True when any variant was cut to its limit. */
  truncated: boolean
  usage: { inputChars: number; outputChars: number }
  variants: PostAiVariant[]
}

/** The provider failed (or answered nothing); a repeat of the same call replays it. */
export class PostAiProviderFailure extends Error {
  readonly code: PostAiFailureCode

  constructor(code: PostAiFailureCode, cause?: unknown) {
    super(`post-ai-provider-failure: ${code}`, { cause })
    this.name = "PostAiProviderFailure"
    this.code = code
  }
}

/** The in-flight marker; `runId` makes it this call's own, so only it may renew, replace or free the key. */
type RunningCall = { hash: string; runId: string; state: "running" }

type StoredCall<Result> =
  | RunningCall
  | { hash: string; result: Result; state: "done" }
  | { code: PostAiFailureCode; hash: string; state: "failed" }

const keyPrefix = (workspaceId: string) => `postai:${workspaceId}`
/** The workspace's AI calls today: the guard's per-day cap, shared with media jobs' pictures. */
const dailyCounterKey = (workspaceId: string) =>
  `${keyPrefix(workspaceId)}:rate:day`

/** The workspace's AI calls for today are used up: waiting minutes does not help, only tomorrow does. */
export const AI_DAILY_LIMIT_CODE = "aiDailyLimitReached"
const dailyLimitException = () =>
  new ChatbotXException(
    "The AI limit for today is reached. Try again tomorrow.",
    AI_DAILY_LIMIT_CODE,
    429,
  )
/** The per-minute limit: a slot frees within a minute. */
export const AI_RATE_LIMITED_CODE = "aiRateLimited"
/** Another call of the same actor is in flight. */
export const AI_REQUEST_IN_PROGRESS_CODE = "aiRequestInProgress"
const rateLimitedException = () =>
  new ChatbotXException(
    "Too many AI writing requests. Try again in a moment.",
    AI_RATE_LIMITED_CODE,
    429,
  )
const inProgressException = () =>
  new ChatbotXException(
    "An AI writing request is already running.",
    AI_REQUEST_IN_PROGRESS_CODE,
    409,
  )
const keyReusedException = () =>
  new ChatbotXException(
    "This idempotency key was already used with a different request.",
    "aiKeyReused",
    422,
  )

const parseStored = <Result>(raw: string | null): StoredCall<Result> | null => {
  if (raw === null) {
    return null
  }
  try {
    return JSON.parse(raw) as StoredCall<Result>
  } catch {
    return null
  }
}

/** What a run reports back to the guard while it works. */
export type GuardedRunContext = {
  /**
   * Call it after every provider call of the run that answered: the run has
   * been charged, so a later failure of it is always replayed (a retry must
   * not pay the earlier calls again), whatever its code.
   */
  paid: () => void
}

/**
 * One guarded paid call of any kind. The idempotency key is reserved (`SET NX`)
 * before anything is paid for, so a repeat, a double click or a retry after a
 * timeout never makes a second provider call: it gets the stored result or
 * failure for 10 minutes, or a 409 while the first call still runs. Then one
 * call per actor at a time, and `postAiLimits()` calls per minute and per day
 * per workspace (30 and 500 by default).
 * Only a provider failure that may have been charged is remembered
 * ({@link REPLAYED_FAILURE_CODES}); a refusal before the call (no model, over
 * a cap) and a failure that charged nothing and the seller can fix
 * (`integrationUnavailable`, `rateLimited`) free the key so the same call can
 * be made again, unless an earlier provider call of the same run was already
 * paid (`GuardedRunContext.paid`): then any failure is replayed too, even one
 * outside the provider (saving the post), as `providerError`.
 * The in-flight claim carries a per-run id: only its own run can renew it,
 * store the outcome over it or free it, so a run whose claim expired never
 * touches another run's claim.
 *
 * `Result` is stored as JSON and replayed from it, so it must survive
 * `JSON.stringify` unchanged: plain data, dates as strings, no `undefined`
 * that matters.
 */
export type GuardedAiRun<Prepared, Result> = {
  /** The caller: a member id, or a constant for an API token. One call at a time each. */
  actorId: string
  idempotencyKey: string
  /**
   * Seconds the whole run may take (all its provider calls together). The one
   * abort signal handed to `produce` fires then, and the in-flight claims live
   * this long plus {@link POST_AI_INFLIGHT_MARGIN_SECONDS}, so a slow chain never
   * loses its claims mid-run. The default keeps the claims at
   * {@link POST_AI_INFLIGHT_TTL_SECONDS}.
   */
  deadlineSeconds?: number
  /** Cheap checks that must fail before any cost (is a model configured?). `context.paid` is for the ops it binds. */
  prepare: (context: GuardedRunContext) => Promise<Prepared>
  /** The paid provider call(s). `signal` aborts at the run's deadline. Throws {@link PostAiProviderFailure}. */
  produce: (prepared: Prepared, signal: AbortSignal) => Promise<Result>
  /** Everything that decides the output; the same key with another request is refused. */
  request: unknown
  /**
   * Fires when the caller gave up (closed the request). It aborts `produce`
   * together with the deadline. A run that is aborted before any paid call
   * frees its key instead of storing a failure the caller would replay.
   */
  requestSignal?: AbortSignal
  workspaceId: string
}

const DEFAULT_DEADLINE_SECONDS =
  POST_AI_INFLIGHT_TTL_SECONDS - POST_AI_INFLIGHT_MARGIN_SECONDS

/** `null` when this call took the key (with `marker`); the stored outcome otherwise (or a throw). */
const reserve = async <Result>(
  idemKey: string,
  marker: RunningCall,
  inflightTtlSeconds: number,
): Promise<{ result: Result } | null> => {
  const attempts = 2
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const claimed = await distributedStore.claimKey(
      idemKey,
      JSON.stringify(marker),
      inflightTtlSeconds,
    )
    if (claimed) {
      return null
    }
    const stored = parseStored<Result>(
      await distributedStore.getKeyOwner(idemKey),
    )
    if (!stored) {
      // Expired between the two calls: try to take it again.
      continue
    }
    if (stored.hash !== marker.hash) {
      throw keyReusedException()
    }
    if (stored.state === "done") {
      return { result: stored.result }
    }
    if (stored.state === "failed") {
      throw new PostAiProviderFailure(stored.code)
    }
    throw inProgressException()
  }
  throw inProgressException()
}

/**
 * Whether a failed run is remembered (replayed) instead of freeing its key. Any
 * failure once the run has paid is replayed, whatever threw it (a provider
 * failure, or a later step such as saving the post), so a retry never pays the
 * same calls again.
 */
const replayedFailureOf = (
  error: unknown,
  hasPaid: boolean,
  requestSignal: AbortSignal | undefined,
): PostAiFailureCode | null => {
  const code = error instanceof PostAiProviderFailure ? error.code : null
  if (hasPaid) {
    return code ?? "providerError"
  }
  return code && REPLAYED_FAILURE_CODES.has(code) && !requestSignal?.aborted
    ? code
    : null
}

/** Replaces this run's own in-flight marker; a key it no longer holds is left alone. */
const settleKey = async <Result>(
  idemKey: string,
  marker: RunningCall,
  outcome: StoredCall<Result>,
): Promise<void> => {
  const settled = await casStore.compareAndSwap(
    idemKey,
    { runId: marker.runId },
    outcome,
    POST_AI_REPLAY_TTL_SECONDS * 1000,
  )
  if (!settled) {
    logger.warn(
      { state: outcome.state },
      "post-ai: the run no longer held its idempotency key; outcome not stored",
    )
  }
}

const takeRateSlot = async (workspaceId: string): Promise<void> => {
  const perMinute = await distributedStore.incrWithWindow(
    `${keyPrefix(workspaceId)}:rate:minute`,
    MINUTE_SECONDS,
  )
  if (perMinute > postAiLimits().perMinute) {
    throw rateLimitedException()
  }
  const perDay = await distributedStore.incrWithWindow(
    dailyCounterKey(workspaceId),
    DAY_SECONDS,
  )
  if (perDay > postAiLimits().perDay) {
    throw dailyLimitException()
  }
}

/**
 * Takes `count` of the workspace's AI calls for today at once (the pictures a
 * media job will draw), on the same per-day counter as the guard, or takes none
 * and refuses with the guard's 429 `aiDailyLimitReached`. Taken before the job
 * exists, so a job never stops halfway at the limit.
 */
export async function takePostAiDailySlots(
  workspaceId: string,
  count: number,
): Promise<void> {
  if (count <= 0) {
    return
  }
  const key = dailyCounterKey(workspaceId)
  let total: number | null = null
  // The counter is only added to once it exists (with its day window); it may
  // expire between the two calls, so it is made again once.
  for (let attempt = 0; attempt < 2 && total === null; attempt += 1) {
    await distributedStore.setNumberIfNotExists(key, 0, DAY_SECONDS)
    total = await distributedStore.incrementCounter(key, count)
  }
  if (total === null) {
    throw new Error("post-ai: the daily AI counter could not be updated")
  }
  if (total > postAiLimits().perDay) {
    await givePostAiDailySlotsBack(workspaceId, count)
    throw dailyLimitException()
  }
}

/** Gives back slots {@link takePostAiDailySlots} took for a job that was not made. */
export async function givePostAiDailySlotsBack(
  workspaceId: string,
  count: number,
): Promise<void> {
  if (count > 0) {
    await distributedStore.incrementCounter(
      dailyCounterKey(workspaceId),
      -count,
    )
  }
}

export async function runGuardedAiCall<Prepared, Result>(
  input: GuardedAiRun<Prepared, Result>,
): Promise<Result> {
  const prefix = keyPrefix(input.workspaceId)
  const idemKey = `${prefix}:idem:${await requestHash(input.idempotencyKey)}`
  const marker: RunningCall = {
    hash: await requestHash(input.request),
    runId: crypto.randomUUID(),
    state: "running",
  }
  const ownMarker = JSON.stringify(marker)

  const deadlineSeconds = input.deadlineSeconds ?? DEFAULT_DEADLINE_SECONDS
  const inflightTtlSeconds = deadlineSeconds + POST_AI_INFLIGHT_MARGIN_SECONDS
  const replay = await reserve<Result>(idemKey, marker, inflightTtlSeconds)
  if (replay) {
    return replay.result
  }

  const busyKey = `${prefix}:busy:${input.actorId}`
  let holdsBusy = false
  let hasPaid = false
  try {
    const prepared = await input.prepare({
      paid: () => {
        hasPaid = true
      },
    })
    // `prepare` may read for a while: the claim's TTL restarts here, right
    // before the deadline starts, so it outlives every paid call of the run.
    // A claim that already expired (another call may hold the key now) stops
    // the run before it pays.
    const stillOwned = await distributedStore.renewKeyIfOwner(
      idemKey,
      ownMarker,
      inflightTtlSeconds,
    )
    if (!stillOwned) {
      throw inProgressException()
    }
    holdsBusy = await distributedStore.claimKey(
      busyKey,
      idemKey,
      inflightTtlSeconds,
    )
    if (!holdsBusy) {
      throw inProgressException()
    }
    await takeRateSlot(input.workspaceId)
    const deadline = AbortSignal.timeout(deadlineSeconds * 1000)
    const result = await input.produce(
      prepared,
      input.requestSignal
        ? AbortSignal.any([deadline, input.requestSignal])
        : deadline,
    )
    await settleKey<Result>(idemKey, marker, {
      hash: marker.hash,
      result,
      state: "done",
    })
    return result
  } catch (error) {
    const replayed = replayedFailureOf(error, hasPaid, input.requestSignal)
    if (replayed) {
      await settleKey<Result>(idemKey, marker, {
        code: replayed,
        hash: marker.hash,
        state: "failed",
      })
    } else {
      await distributedStore.releaseKeyIfOwner(idemKey, ownMarker)
    }
    throw error
  } finally {
    if (holdsBusy) {
      await distributedStore.releaseKeyIfOwner(busyKey, idemKey)
    }
  }
}

export type GeneratePostTextRun<Prepared> = Omit<
  GuardedAiRun<Prepared, PostAiDraft | string>,
  "produce"
> & {
  /** Characters of untrusted text the provider receives (reported back as usage). */
  inputChars: number
  /** Each network's text limit; the answer is cut to fit all of them. */
  limits: readonly ProviderTextLimit[]
  /** The one paid provider call. Throws {@link PostAiProviderFailure}. */
  produce: (prepared: Prepared) => Promise<PostAiDraft | string>
}

/**
 * The destinations with these ids (each id once), or 422 on `field` when one is
 * not this workspace's.
 */
export async function findWorkspaceDestinations(props: {
  field: string
  ids: readonly string[]
  workspaceId: string
}): Promise<Awaited<ReturnType<typeof socialPostRepository.findDestinations>>> {
  const ids = [...new Set(props.ids)]
  const rows = await socialPostRepository.findDestinations({
    ids,
    workspaceId: props.workspaceId,
  })
  if (rows.length !== ids.length) {
    throw validationException(props.field, "A destination was not found.")
  }
  return rows
}

class SocialPostAiService {
  /**
   * The networks the destinations belong to, and the text limit of each one
   * that documents a limit. The networks come from the destinations, never from
   * the limits: a network with no limit (Facebook) is still written for.
   */
  async textTargetsForDestinations(input: {
    destinationIds: string[]
    workspaceId: string
  }): Promise<{ limits: ProviderTextLimit[]; providers: SocialProvider[] }> {
    if (input.destinationIds.length === 0) {
      return { limits: [], providers: [] }
    }
    const rows = await findWorkspaceDestinations({
      field: "destinationIds",
      ids: input.destinationIds,
      workspaceId: input.workspaceId,
    })
    const providers: SocialProvider[] = [
      ...new Set(rows.map((row) => row.provider)),
    ]
    return { limits: postTextLimitsFor(providers), providers }
  }

  /** One guarded text generation: {@link runGuardedAiCall}, with the answer cut to the networks' limits. */
  async generate<Prepared>(
    input: GeneratePostTextRun<Prepared>,
  ): Promise<PostAiResult> {
    return await runGuardedAiCall<Prepared, PostAiResult>({
      ...input,
      produce: async (prepared) =>
        this.finish(await input.produce(prepared), input),
    })
  }

  private finish(
    raw: PostAiDraft | string,
    input: Pick<GeneratePostTextRun<unknown>, "inputChars" | "limits">,
  ): PostAiResult {
    const draft: PostAiDraft =
      typeof raw === "string" ? { variants: [{ text: raw }] } : raw
    const variants = draft.variants.flatMap((item): PostAiVariant[] => {
      const cleaned = stripControlCharacters(item.text).trim()
      if (!cleaned) {
        return []
      }
      // A per-network version is cut to its own network's limit only (none
      // when that network documents none); a shared one fits every network.
      const limits = item.provider
        ? input.limits.filter((limit) => limit.provider === item.provider)
        : input.limits
      const { text, truncated } = clampToLimits(cleaned, limits)
      return [
        {
          limit: shortestLimit(limits),
          provider: item.provider ?? null,
          text,
          truncated,
        },
      ]
    })
    const hashtags = draft.hashtags ?? []
    const [first] = variants
    if (!first && hashtags.length === 0) {
      throw new PostAiProviderFailure("emptyOutput")
    }
    const text = first?.text ?? hashtags.join(" ")
    return {
      hashtags,
      limit: shortestLimit(input.limits),
      text,
      truncated: variants.some((item) => item.truncated),
      usage: {
        inputChars: input.inputChars,
        outputChars:
          variants.reduce((sum, item) => sum + item.text.length, 0) ||
          text.length,
      },
      variants,
    }
  }
}

export const socialPostAiService = new SocialPostAiService()
