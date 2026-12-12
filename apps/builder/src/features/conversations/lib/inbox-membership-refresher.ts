import { INBOX_MEMBERSHIP_MAX_IDS } from "@chatbotx.io/database/partials"
import type { RecheckConversationMembershipResponse } from "../schema/resource"

/** Wait after the first event of a burst, so one request covers it. */
export const MEMBERSHIP_COALESCE_MS = 400

/** The least time between two requests of one tab, however steady the events are. */
export const MEMBERSHIP_MIN_REQUEST_SPACING_MS = 4000

/** Wait before a failed batch is asked for again. */
export const MEMBERSHIP_RETRY_DELAY_MS = 5000

/** A batch that keeps failing is given up after this many tries. */
export const MEMBERSHIP_MAX_ATTEMPTS = 3

/**
 * Most rows one interval pass re-checks (four requests at the batch size).
 * A pass takes loaded rows the current cycle has not checked yet, so every
 * loaded row is reached however the list moves between passes.
 */
export const MEMBERSHIP_INTERVAL_MAX_ROWS = 200

export type MembershipRow =
  RecheckConversationMembershipResponse["data"][number]

export type InboxMembershipRefresherOptions = {
  /**
   * Called as a request is sent. The returned token stamps the moment the
   * server was asked, which is what an answer is as new as (not its arrival),
   * and comes back with the answer and when the request settles.
   */
  beginCheck: () => number
  /** Called once a request has settled, with or without an answer. */
  endCheck: (sentAt: number) => void
  /** Applies one answer: `checkedIds` were asked about, `rows` are the ones still listed, `sentAt` is the token `beginCheck` returned. */
  apply: (
    checkedIds: readonly string[],
    rows: MembershipRow[],
    sentAt: number,
  ) => void
  /** Asks the server about at most `INBOX_MEMBERSHIP_MAX_IDS` conversations. */
  fetchMembership: (conversationIds: string[]) => Promise<MembershipRow[]>
  /** Identifies the list the answer is for (the filters in force); an answer for another list is dropped. */
  listIdentity: () => unknown
  /** The ids of the loaded rows, newest first. */
  loadedIds: () => readonly string[]
  /** Whether a row of this conversation is loaded; other ids are never asked about. */
  isLoaded: (conversationId: string) => boolean
  /** Whether any filter of the list can change a row's membership; without one nothing is asked, and what is pending is forgotten. */
  isActive: () => boolean
  /** Whether asking again can succeed (a network error, a 5xx, a timeout, a rate limit); a rejected request never can, so its batch is dropped. */
  isRetryable: (error: unknown) => boolean
  /** Called when a batch is given up: not retryable, or `MEMBERSHIP_MAX_ATTEMPTS` tries used. */
  onGiveUp?: (conversationIds: string[], error: unknown) => void
}

export type InboxMembershipRefresher = {
  dispose: () => void
  /** Records conversations an event touched; only loaded ones are kept. */
  notify: (conversationIds: readonly string[]) => void
  /** Re-checks the next `MEMBERSHIP_INTERVAL_MAX_ROWS` loaded rows, for filters no event can follow. */
  recheckLoaded: () => void
}

/**
 * Keeps a filtered list's rows in step with realtime events without a request
 * per event:
 *
 * - ids are intersected with the loaded rows and held in one pending set
 *   (never larger than the loaded list);
 * - a burst is coalesced for `MEMBERSHIP_COALESCE_MS`, and two requests are
 *   never closer than `MEMBERSHIP_MIN_REQUEST_SPACING_MS`;
 * - at most one request is in flight, one batch of `INBOX_MEMBERSHIP_MAX_IDS`
 *   at a time; ids that arrive meanwhile stay pending for a later request;
 * - a row that an event touched while its answer was on the way is never
 *   removed by that answer (it may predate the event): it is asked about again;
 * - an answer is applied only while the list it was asked for is still the
 *   current one (a filter change or a reload drops it), and it is as new as
 *   the moment its request was sent;
 * - a failed batch is requeued up to `MEMBERSHIP_MAX_ATTEMPTS` times when
 *   asking again can help, and dropped at once when it cannot; it never blocks
 *   the ids behind it. No timer outlives `dispose`.
 */
export const createInboxMembershipRefresher = (
  options: InboxMembershipRefresherOptions,
): InboxMembershipRefresher => {
  const pending = new Set<string>()
  const attempts = new Map<string, number>()
  let isDisposed = false
  let isInFlight = false
  let lastRequestAt = Number.NEGATIVE_INFINITY
  const checkedThisCycle = new Set<string>()
  let cycleListIdentity: unknown
  let coalesceTimer: ReturnType<typeof setTimeout> | null = null
  const retryTimers = new Set<ReturnType<typeof setTimeout>>()

  const takeBatch = (): string[] => {
    const batch: string[] = []
    for (const conversationId of pending) {
      if (batch.length === INBOX_MEMBERSHIP_MAX_IDS) {
        break
      }
      pending.delete(conversationId)
      if (options.isLoaded(conversationId)) {
        batch.push(conversationId)
      } else {
        attempts.delete(conversationId)
      }
    }
    return batch
  }

  const schedule = (): void => {
    if (
      isDisposed ||
      pending.size === 0 ||
      coalesceTimer !== null ||
      isInFlight
    ) {
      return
    }
    const delay = Math.max(
      MEMBERSHIP_COALESCE_MS,
      lastRequestAt + MEMBERSHIP_MIN_REQUEST_SPACING_MS - Date.now(),
    )
    coalesceTimer = setTimeout(() => {
      coalesceTimer = null
      drain().catch(() => undefined)
    }, delay)
  }

  const requeueLater = (batch: string[], error: unknown): void => {
    const retryable: string[] = []
    const exhausted: string[] = []
    for (const conversationId of batch) {
      const tries = (attempts.get(conversationId) ?? 0) + 1
      attempts.set(conversationId, tries)
      if (tries >= MEMBERSHIP_MAX_ATTEMPTS) {
        attempts.delete(conversationId)
        exhausted.push(conversationId)
      } else {
        retryable.push(conversationId)
      }
    }
    if (exhausted.length > 0) {
      options.onGiveUp?.(exhausted, error)
    }
    if (retryable.length === 0) {
      return
    }
    const timer = setTimeout(() => {
      retryTimers.delete(timer)
      for (const conversationId of retryable) {
        pending.add(conversationId)
      }
      schedule()
    }, MEMBERSHIP_RETRY_DELAY_MS)
    retryTimers.add(timer)
  }

  const dropBatch = (batch: string[], error: unknown): void => {
    for (const conversationId of batch) {
      attempts.delete(conversationId)
    }
    options.onGiveUp?.(batch, error)
  }

  /** One request for one batch; the next one is scheduled once it settles. */
  const drain = async (): Promise<void> => {
    if (isDisposed || isInFlight) {
      return
    }
    // The filters were cleared while ids waited: there is nothing to check.
    if (!options.isActive()) {
      pending.clear()
      attempts.clear()
      return
    }
    const batch = takeBatch()
    if (batch.length === 0) {
      return
    }
    const askedFor = options.listIdentity()
    isInFlight = true
    lastRequestAt = Date.now()
    const sentAt = options.beginCheck()
    try {
      const rows = await options.fetchMembership(batch)
      if (isDisposed) {
        return
      }
      for (const conversationId of batch) {
        attempts.delete(conversationId)
      }
      if (options.listIdentity() === askedFor) {
        // An id an event touched meanwhile is still pending: this answer may
        // predate the event, so it cannot remove the row.
        options.apply(
          batch.filter((conversationId) => !pending.has(conversationId)),
          rows,
          sentAt,
        )
      }
    } catch (error) {
      if (!isDisposed && options.listIdentity() === askedFor) {
        if (options.isRetryable(error)) {
          requeueLater(batch, error)
        } else {
          dropBatch(batch, error)
        }
      }
    } finally {
      options.endCheck(sentAt)
      isInFlight = false
      schedule()
    }
  }

  return {
    notify: (conversationIds) => {
      if (isDisposed) {
        return
      }
      for (const conversationId of conversationIds) {
        if (options.isLoaded(conversationId)) {
          pending.add(conversationId)
        }
      }
      schedule()
    },
    recheckLoaded: () => {
      if (isDisposed) {
        return
      }
      // A new list (filters changed or reloaded) starts a new cycle: what was
      // asked for the old one was answered for a list no longer shown.
      if (options.listIdentity() !== cycleListIdentity) {
        cycleListIdentity = options.listIdentity()
        checkedThisCycle.clear()
      }
      const loadedIds = options.loadedIds()
      let unchecked = loadedIds.filter((id) => !checkedThisCycle.has(id))
      if (unchecked.length === 0) {
        checkedThisCycle.clear()
        unchecked = [...loadedIds]
      }
      for (const conversationId of unchecked.slice(
        0,
        MEMBERSHIP_INTERVAL_MAX_ROWS,
      )) {
        checkedThisCycle.add(conversationId)
        pending.add(conversationId)
      }
      schedule()
    },
    dispose: () => {
      isDisposed = true
      pending.clear()
      attempts.clear()
      if (coalesceTimer !== null) {
        clearTimeout(coalesceTimer)
        coalesceTimer = null
      }
      for (const timer of retryTimers) {
        clearTimeout(timer)
      }
      retryTimers.clear()
    },
  }
}
