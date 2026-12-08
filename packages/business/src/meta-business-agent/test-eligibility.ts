import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { withCache } from "@chatbotx.io/redis"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { META_BUSINESS_AGENT_ADAPTERS } from "./adapters"
import { type TestNumber, toTestNumber } from "./audience"
import { META_BUSINESS_AGENT_ERROR_CODES } from "./errors"
import {
  allowlistCacheKey,
  allowlistFailureCacheKey,
  callMeta,
  META_BUSINESS_AGENT_LOCKS,
  type MetaBusinessAgentRequest,
  overviewCacheOptions,
  peekCache,
  requireTarget,
  runLocked,
} from "./runtime"
import type { ConsumerIdentities, MetaBusinessAgentTarget } from "./target"

/**
 * Where a customer stands against the test-number list of a number that answers
 * test numbers only:
 * - `eligible`: the customer is on the list (Meta AI answers them; never taken);
 * - `excluded`: the customer is not on it, and the list could be compared in
 *   full (the contact has the identity kind of EVERY entry);
 * - `unknown`: anything else, or the list could not be read. Never arms a watch.
 */
export type TestEligibility = "eligible" | "excluded" | "unknown"

type IdentityKind = "phone" | "bsuid"

type IdentityKindRule = {
  /** The entry's value of this kind, `null` when the entry is of another kind. */
  fromEntry: (entry: TestNumber) => string | null
  /** The contact's value of this kind, `null` when the contact has none. */
  fromContact: (identities: ConsumerIdentities) => string | null
  /** Meta may send a number with or without `+`; compared by its digits. */
  normalise: (value: string) => string
}

const NON_DIGITS = /\D/g

/** One rule per identity kind the list can hold; the comparison itself never branches on a kind. */
const IDENTITY_KIND_RULES: Record<IdentityKind, IdentityKindRule> = {
  phone: {
    fromEntry: (entry) => entry.phoneNumber,
    fromContact: (identities) => identities.phoneE164,
    normalise: (value) => value.replace(NON_DIGITS, ""),
  },
  bsuid: {
    fromEntry: (entry) => entry.bsuid,
    fromContact: (identities) => identities.bsuid,
    normalise: (value) => value,
  },
}

const IDENTITY_KINDS = Object.keys(IDENTITY_KIND_RULES) as IdentityKind[]

/** The kind of one entry, `null` for an entry that names neither (it can never be compared). */
const kindOfEntry = (entry: TestNumber): IdentityKind | null =>
  IDENTITY_KINDS.find((kind) => IDENTITY_KIND_RULES[kind].fromEntry(entry)) ??
  null

type ResolveTestEligibilityInput = {
  identities: ConsumerIdentities
  /** `null` when the list could not be read. */
  testNumbers: readonly TestNumber[] | null
}

/**
 * A phone entry is compared to the contact's phone and a BSUID entry to its
 * BSUID. Any match is `eligible`. No match is `excluded` only when EVERY entry
 * was comparable (an empty list qualifies: nobody is listed); otherwise a
 * customer of another identity kind might be on the list, which is `unknown`.
 */
export const resolveTestEligibility = (
  input: ResolveTestEligibilityInput,
): TestEligibility => {
  if (input.testNumbers === null) {
    return "unknown"
  }
  let isEveryEntryComparable = true
  for (const entry of input.testNumbers) {
    const kind = kindOfEntry(entry)
    if (kind === null) {
      isEveryEntryComparable = false
      continue
    }
    const rule = IDENTITY_KIND_RULES[kind]
    const contactValue = rule.fromContact(input.identities)
    if (contactValue === null) {
      isEveryEntryComparable = false
      continue
    }
    const entryValue = rule.fromEntry(entry)
    if (
      entryValue !== null &&
      rule.normalise(entryValue) === rule.normalise(contactValue)
    ) {
      return "eligible"
    }
  }
  return isEveryEntryComparable ? "excluded" : "unknown"
}

type ContactIdentityColumns = Pick<
  ContactInboxModel,
  "sourceId" | "sourceUserId" | "sourceUsername"
>

/** A hot path never queues long behind a load already in flight. */
const TEST_LIST_LOCK_WAIT_SECONDS = 2
/** After a failed read, arming leaves Meta alone this long (the overview tag drops it sooner). */
const TEST_LIST_FAILURE_BACKOFF_SECONDS = 60

/**
 * The number's test list (at most 20 entries), read through the per-inbox
 * overview cache: one key per inbox under the overview tag, so an add, a remove
 * or an audience change drops it and a burst of standby messages costs no Meta
 * call inside the 30 s TTL. A load that fails is not cached and throws. The load
 * is single-flight: a caller that finds it in flight (the lock is busy) and no
 * cached list throws `busy` instead of reading Meta itself, so a cold cache under
 * a burst costs one Meta call, not one per waiter.
 */
export const loadTestList = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  options: { isBackedOff?: boolean } = {},
): Promise<TestNumber[]> => {
  const cacheOptions = overviewCacheOptions(request.inboxId)
  const key = allowlistCacheKey(request.inboxId)
  const cached = await peekCache<TestNumber[]>(key, cacheOptions)
  if (cached) {
    return cached
  }
  const lock = META_BUSINESS_AGENT_LOCKS.allowlistLoad(request.inboxId)
  const read = async () =>
    (await callMeta("read", () => request.gateway.listAllowlist(target))).map(
      toTestNumber,
    )
  try {
    return await runLocked(
      { ...lock, retryTimeoutInSeconds: TEST_LIST_LOCK_WAIT_SECONDS },
      () =>
        withCache(
          key,
          options.isBackedOff ? () => readWithBackoff(request, read) : read,
          cacheOptions,
        ),
    )
  } catch (err) {
    if (!isBusyFailure(err)) {
      throw err
    }
    // A load (or an invalidation) holds the lock: whoever held it may have filled
    // the cache by now. If not, this call does not read Meta on its own.
    const filled = await peekCache<TestNumber[]>(key, cacheOptions)
    if (filled) {
      return filled
    }
    throw err
  }
}

const failureMarker = (request: MetaBusinessAgentRequest) => ({
  key: allowlistFailureCacheKey(request.inboxId),
  options: {
    ...overviewCacheOptions(request.inboxId),
    ttl: TEST_LIST_FAILURE_BACKOFF_SECONDS,
  },
})

const hasRecentReadFailure = async (
  request: MetaBusinessAgentRequest,
): Promise<boolean> => {
  const { key, options } = failureMarker(request)
  try {
    return (await peekCache<boolean>(key, options)) === true
  } catch {
    return false
  }
}

const rememberReadFailure = async (
  request: MetaBusinessAgentRequest,
): Promise<void> => {
  const { key, options } = failureMarker(request)
  try {
    await withCache(key, () => Promise.resolve(true), options)
  } catch (err) {
    logger.warn(
      { err, inboxId: request.inboxId },
      "Could not remember the failed test-list read",
    )
  }
}

/** A read that was skipped because one failed within the backoff window. */
class RecentTestListReadFailure extends Error {}

/**
 * The cold-cache read of the ARMING path, run under the load lock: the failure
 * marker is checked and written here, in the same critical section as the
 * read. Callers that queued behind a failed load find the marker the holder
 * wrote and skip Meta, instead of each reading it again after the lock frees.
 */
const readWithBackoff = async <TList>(
  request: MetaBusinessAgentRequest,
  read: () => Promise<TList>,
): Promise<TList> => {
  if (await hasRecentReadFailure(request)) {
    throw new RecentTestListReadFailure()
  }
  try {
    return await read()
  } catch (err) {
    await rememberReadFailure(request)
    throw err
  }
}

const isBusyFailure = (err: unknown): boolean =>
  err instanceof ChatbotXException &&
  err.code === META_BUSINESS_AGENT_ERROR_CODES.busy

const compareContact = (
  target: MetaBusinessAgentTarget,
  contactInbox: ContactIdentityColumns,
  testNumbers: readonly TestNumber[],
): TestEligibility =>
  resolveTestEligibility({
    identities: META_BUSINESS_AGENT_ADAPTERS[
      target.channel
    ].resolveConsumerIdentities({
      sourceId: contactInbox.sourceId,
      sourceUserId: contactInbox.sourceUserId ?? null,
      sourceUsername: contactInbox.sourceUsername ?? null,
    }),
    testNumbers,
  })

/**
 * For ARMING: a list that cannot be read is `unknown`, never a failure, and
 * unknown never arms. A failed read (not mere contention) is remembered for 60 s,
 * so a burst of customers while Meta is down costs one call, not one each. The
 * marker is checked before the lock (no wait for a known failure) and again,
 * with its write, inside it (see `readWithBackoff`).
 */
export const loadTestEligibility = async (
  request: MetaBusinessAgentRequest,
  contactInbox: ContactIdentityColumns,
  /** The number's target when the caller already resolved it (one lookup per message). */
  knownTarget?: MetaBusinessAgentTarget,
): Promise<TestEligibility> => {
  const target = knownTarget ?? (await requireTarget(request))
  if (await hasRecentReadFailure(request)) {
    return "unknown"
  }
  try {
    return compareContact(
      target,
      contactInbox,
      await loadTestList(request, target, { isBackedOff: true }),
    )
  } catch (err) {
    if (err instanceof RecentTestListReadFailure) {
      return "unknown"
    }
    logger.warn(
      { err, inboxId: request.inboxId },
      "Could not read the test-number list to compare a customer; treating them as unknown",
    )
    return "unknown"
  }
}

/**
 * For the watch JOB: a list that cannot be read throws (so the queue retries),
 * instead of passing for "no longer eligible". Only a list that was read and
 * compared gives `eligible`, `excluded` or `unknown`.
 */
export const loadTestEligibilityOrThrow = async (
  request: MetaBusinessAgentRequest,
  contactInbox: ContactIdentityColumns,
): Promise<TestEligibility> => {
  const target = await requireTarget(request)
  return compareContact(
    target,
    contactInbox,
    await loadTestList(request, target),
  )
}
