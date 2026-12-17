import type { TypingIndicatorLifetime } from "@chatbotx.io/sdk"
import {
  ChatJobAction,
  type ChatJobSendTyping,
  chatQueue,
} from "@chatbotx.io/worker-config"
import type { JobsOptions } from "bullmq"
import { broadcastPriorityJobOptions } from "../integration/handlers/flow-utils"

/** Safety margin kept before a fixed-lifetime indicator lapses, capped at 5 s. */
const MAX_REFRESH_MARGIN_MS = 5000
const REFRESH_MARGIN_RATIO = 5

type PlanInput = {
  lifetime: TypingIndicatorLifetime
  shownAt: number
  deadline: number
}

const planStrategies: {
  [Kind in TypingIndicatorLifetime["kind"]]: (
    lifetime: Extract<TypingIndicatorLifetime, { kind: Kind }>,
    shownAt: number,
    deadline: number,
  ) => number[]
} = {
  // The channel hides it after the requested seconds; nothing to refresh.
  requestedDuration: () => [],
  expiresAfter: (lifetime, shownAt, deadline) => {
    const { visibleForMs } = lifetime
    const refreshEveryMs =
      visibleForMs -
      Math.min(
        MAX_REFRESH_MARGIN_MS,
        Math.floor(visibleForMs / REFRESH_MARGIN_RATIO),
      )
    const runAts: number[] = []
    for (
      let lastShownAt = shownAt;
      lastShownAt + visibleForMs < deadline;
      lastShownAt += refreshEveryMs
    ) {
      runAts.push(lastShownAt + refreshEveryMs)
    }
    return runAts
  },
}

/**
 * The times at which a typing indicator shown at `shownAt` must be sent again
 * to stay visible until `deadline`.
 */
export function planTypingRefreshes({
  lifetime,
  shownAt,
  deadline,
}: PlanInput): number[] {
  // Safe: the key is `lifetime.kind`, so the entry takes that exact variant;
  // TS cannot correlate a lookup in a union-keyed map with its argument.
  const plan = planStrategies[lifetime.kind] as (
    lifetime: TypingIndicatorLifetime,
    shownAt: number,
    deadline: number,
  ) => number[]
  return plan(lifetime, shownAt, deadline)
}

type ScheduleInput = {
  runAts: number[]
  now: number
  /** When the wait ends: a refresh that runs later is skipped. */
  deadline: number
  data: Omit<ChatJobSendTyping["data"], "typing">
  /** Dedupes a parent retry while a refresh is still pending. Must not contain ":". */
  jobKey: string | undefined
}

/** Enqueue one delayed `sendTyping` job per refresh time. */
export async function scheduleTypingRefreshes({
  runAts,
  now,
  deadline,
  data,
  jobKey,
}: ScheduleInput): Promise<void> {
  if (runAts.length === 0) {
    return
  }

  const priority = broadcastPriorityJobOptions(data.metadata)
  await chatQueue.addBulk(
    runAts.map((runAt, index) => {
      const opts: JobsOptions = {
        delay: Math.max(0, runAt - now),
        attempts: 1,
        removeOnComplete: true,
        removeOnFail: true,
        ...priority,
        ...(jobKey === undefined
          ? {}
          : { jobId: `flow-typing-${jobKey}-${index}` }),
      }
      return {
        name: ChatJobAction.sendTyping,
        data: {
          type: ChatJobAction.sendTyping,
          data: { ...data, typing: true, expiresAt: deadline },
        },
        opts,
      }
    }),
  )
}
