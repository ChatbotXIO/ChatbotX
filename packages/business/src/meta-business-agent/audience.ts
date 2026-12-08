import type {
  AgentSettings,
  AgentSettingsPatch,
  AiAudience,
  AllowlistEntry,
  AllowlistInput,
} from "@chatbotx.io/integration-meta-business-agent"
import { normalizePhoneToE164 } from "../contact/phone"
import { validationException } from "../errors"
import { logger } from "../logger"
import { type AUDIENCES, MAX_TEST_NUMBERS } from "./constants"
import {
  isMetaBusinessAgentFailure,
  isMetaBusinessAgentFailureCode,
  metaBusinessAgentOutcomeUnknownException,
  metaBusinessAgentTestNumbersFullException,
  metaBusinessAgentUnexpectedResponseException,
} from "./errors"
import { deleteIfPresent, writeOnce } from "./knowledge-write"
import {
  callMeta,
  invalidateOverview,
  META_BUSINESS_AGENT_LOCKS,
  type MetaBusinessAgentRequest,
  requireTarget,
  runAfterRolloutChanged,
  runLockedWrite,
} from "./runtime"
import { DEFAULT_AUDIENCE, readSettings } from "./status"
import type { MetaBusinessAgentTarget } from "./target"

export type Audience = (typeof AUDIENCES)[number]

const AUDIENCE_BY_META: Record<AiAudience, Audience> = {
  EVERYONE: "everyone",
  ALLOWLISTED_ONLY: "testNumbersOnly",
}

const META_BY_AUDIENCE: Record<Audience, AiAudience> = {
  everyone: "EVERYONE",
  testNumbersOnly: "ALLOWLISTED_ONLY",
}

export const toMetaAudience = (audience: Audience): AiAudience =>
  META_BY_AUDIENCE[audience]

/** A switched-on agent whose audience Meta did not report is not claimed to answer everyone. */
export const toAudience = (settings: AgentSettings): Audience =>
  AUDIENCE_BY_META[settings.ai_audience ?? DEFAULT_AUDIENCE]

export type TestNumber = {
  id: string
  phoneNumber: string | null
  bsuid: string | null
}

/** Exactly one identity: a phone number (any format with its country code) or a BSUID. */
export type PhoneTestNumberInput = { phoneNumber: string; bsuid?: never }
export type BsuidTestNumberInput = { bsuid: string; phoneNumber?: never }
export type TestNumberInput = PhoneTestNumberInput | BsuidTestNumberInput

export type AudienceState = {
  audience: Audience
  testNumbers: TestNumber[]
  maxTestNumbers: number
}

export type AddTestNumberResult = {
  testNumber: TestNumber
  /** True when the same identity was already on the list: nothing was added. */
  alreadyPresent: boolean
}

export const toTestNumber = (entry: AllowlistEntry): TestNumber => ({
  id: entry.id,
  phoneNumber: entry.consumer_phone_number ?? null,
  bsuid: entry.consumer_bsuid ?? null,
})

/** The vendor body for one identity; a malformed or doubled identity is the caller's validation error. */
const toAllowlistInput = (input: TestNumberInput): AllowlistInput => {
  const hasPhone = input.phoneNumber !== undefined
  const hasBsuid = input.bsuid !== undefined
  if (hasPhone === hasBsuid) {
    throw validationException(
      "phoneNumber",
      "Give either a phone number or a BSUID, not both",
    )
  }
  if (input.phoneNumber !== undefined) {
    const phone = normalizePhoneToE164(input.phoneNumber, null)
    if (!phone) {
      throw validationException(
        "phoneNumber",
        "Include the country code, like +84901234567",
      )
    }
    return { consumer_phone_number: phone }
  }
  const bsuid = input.bsuid?.trim() ?? ""
  if (!bsuid) {
    throw validationException("bsuid", "Enter the BSUID")
  }
  return { consumer_bsuid: bsuid }
}

const isSameIdentity = (entry: AllowlistEntry, input: AllowlistInput) =>
  input.consumer_phone_number === undefined
    ? entry.consumer_bsuid === input.consumer_bsuid
    : entry.consumer_phone_number === input.consumer_phone_number

/** The error for a write that was not confirmed: a 200 that did not apply is a surprise, an unknown outcome stays unknown. */
const unconfirmedWrite = (isUnknownOutcome: boolean) =>
  isUnknownOutcome
    ? metaBusinessAgentOutcomeUnknownException()
    : metaBusinessAgentUnexpectedResponseException()

/**
 * One settings PUT, to be run under the settings lock. A definitive refusal
 * leaves as its own error with nothing changed. Otherwise the write counts only
 * when `isConfirmed` accepts what Meta reports: the PUT's own answer, or, when
 * that does not show it (or the outcome is unknown: timeout, 5xx), one read of
 * what Meta now reports. The caller decides what "confirmed" means by comparing
 * the same normalised view it reads the settings through, so equivalent
 * representations match. Not confirmed (or the read fails) leaves as an error of
 * the write's own kind, and nothing after it may run as if it had succeeded.
 */
export const putSettings = async (
  request: MetaBusinessAgentRequest,
  target: MetaBusinessAgentTarget,
  patch: AgentSettingsPatch,
  isConfirmed: (reported: AgentSettings) => boolean,
): Promise<AgentSettings> => {
  let isUnknownOutcome = false
  try {
    const answer = await request.gateway.updateSettings(target, patch)
    if (isConfirmed(answer)) {
      return answer
    }
  } catch (error) {
    if (!(isMetaBusinessAgentFailure(error) && error.outcomeUnknown)) {
      throw error
    }
    isUnknownOutcome = true
  }
  let reported: AgentSettings
  try {
    reported = await readSettings(request, target)
  } catch (readError) {
    logger.warn(
      { err: readError, inboxId: request.inboxId },
      "Could not confirm a Meta Business Agent settings write",
    )
    throw unconfirmedWrite(isUnknownOutcome)
  }
  if (!isConfirmed(reported)) {
    throw unconfirmedWrite(isUnknownOutcome)
  }
  return reported
}

const getAudience = async (
  request: MetaBusinessAgentRequest,
): Promise<AudienceState> => {
  const target = await requireTarget(request)
  return await callMeta("read", async () => {
    const [settings, entries] = await Promise.all([
      readSettings(request, target),
      request.gateway.listAllowlist(target),
    ])
    return {
      audience: toAudience(settings),
      testNumbers: entries.map(toTestNumber),
      maxTestNumbers: MAX_TEST_NUMBERS,
    }
  })
}

/**
 * After a SUCCESSFUL audience or test-list change, the owner labels guessed while
 * the agent answered everyone no longer describe anyone. Clearing them touches
 * many rows, so it is scheduled as a background job through an injected port
 * and never runs on the request path. Best effort: the change already happened
 * at Meta, and a label that is not cleared decides exactly like the guess did.
 *
 * Phase 4 dependency: the D1 (agent off) take-back must decide with
 * `resolveTakeBackDecision`, not with `resolveStage`'s `ai_agent` label check,
 * in the same release that wires this job; once labels are cleared, the label
 * check would never take those threads back.
 */
const scheduleInferredLabelClear = async (
  request: MetaBusinessAgentRequest,
): Promise<void> => {
  try {
    await request.scheduleInferredOwnerLabelClear?.({
      workspaceId: request.workspaceId,
      inboxId: request.inboxId,
    })
  } catch (err) {
    logger.warn(
      { err, inboxId: request.inboxId },
      "Could not schedule the inferred owner label clear after an audience change",
    )
  }
}

/**
 * Changes who the AI answers. Under the settings lock; when the agent is live
 * the channel then refreshes its routing bookkeeping (a failure there is logged
 * only). The caller reads the overview afterwards.
 */
const changeAudience = async (
  request: MetaBusinessAgentRequest,
  audience: Audience,
): Promise<void> => {
  const target = await requireTarget(request)
  try {
    await runLockedWrite(
      META_BUSINESS_AGENT_LOCKS.settings(request.inboxId),
      "write",
      async () => {
        const applied = await putSettings(
          request,
          target,
          { ai_audience: META_BY_AUDIENCE[audience] },
          (reported) => reported.ai_audience === META_BY_AUDIENCE[audience],
        )
        if (applied.rollout.enabled) {
          await runAfterRolloutChanged(request, target)
        }
      },
    )
  } finally {
    await invalidateOverview(request.inboxId)
  }
  await scheduleInferredLabelClear(request)
}

/** Meta answers a duplicate and a malformed identity with the same 400. */
const isAmbiguousRejection = (error: unknown): boolean =>
  isMetaBusinessAgentFailureCode(error, "invalidRequest") ||
  isMetaBusinessAgentFailureCode(error, "contentRejected")

/**
 * Retry-safe: an identity already on the list is the result; a 20-entry list is
 * refused before the POST. An ambiguous 400 is told apart by listing again: the
 * identity now present (a concurrent add), a full list, or a genuine rejection.
 */
const addTestNumber = async (
  request: MetaBusinessAgentRequest,
  input: TestNumberInput,
): Promise<AddTestNumberResult> => {
  const identity = toAllowlistInput(input)
  const target = await requireTarget(request)
  let result: AddTestNumberResult
  try {
    result = await runLockedWrite(
      META_BUSINESS_AGENT_LOCKS.settings(request.inboxId),
      "write",
      async () => {
        const list = () => request.gateway.listAllowlist(target)
        const entries = await list()
        const existing = entries.find((entry) =>
          isSameIdentity(entry, identity),
        )
        if (existing) {
          return { testNumber: toTestNumber(existing), alreadyPresent: true }
        }
        if (entries.length >= MAX_TEST_NUMBERS) {
          throw metaBusinessAgentTestNumbersFullException(MAX_TEST_NUMBERS)
        }
        try {
          const created = await writeOnce(
            () => request.gateway.addAllowlistEntry(target, identity),
            list,
            (entry) => isSameIdentity(entry, identity),
          )
          return { testNumber: toTestNumber(created), alreadyPresent: false }
        } catch (error) {
          if (!isAmbiguousRejection(error)) {
            throw error
          }
          const current = await list()
          const present = current.find((entry) =>
            isSameIdentity(entry, identity),
          )
          if (present) {
            return { testNumber: toTestNumber(present), alreadyPresent: true }
          }
          if (current.length >= MAX_TEST_NUMBERS) {
            throw metaBusinessAgentTestNumbersFullException(MAX_TEST_NUMBERS)
          }
          throw error
        }
      },
    )
  } finally {
    await invalidateOverview(request.inboxId)
  }
  if (!result.alreadyPresent) {
    await scheduleInferredLabelClear(request)
  }
  return result
}

/** A 404 from Meta counts as removed. */
const removeTestNumber = async (
  request: MetaBusinessAgentRequest,
  testNumberId: string,
): Promise<void> => {
  const target = await requireTarget(request)
  let isRemoved = false
  try {
    await runLockedWrite(
      META_BUSINESS_AGENT_LOCKS.settings(request.inboxId),
      "write",
      () =>
        deleteIfPresent(async () => {
          await request.gateway.deleteAllowlistEntry(target, testNumberId)
          isRemoved = true
        }),
    )
  } finally {
    await invalidateOverview(request.inboxId)
  }
  // A 404 means it was already gone: nothing changed, nothing to forget.
  if (isRemoved) {
    await scheduleInferredLabelClear(request)
  }
}

/** Who the AI answers and the test numbers; every method takes the provider gateway. */
export const metaBusinessAgentAudienceOperations = {
  getAudience,
  changeAudience,
  addTestNumber,
  removeTestNumber,
}
