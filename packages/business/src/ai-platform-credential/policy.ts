import type {
  PlatformAiCapability,
  PlatformAiPolicyRow,
} from "@chatbotx.io/database/partials"
import { ChatbotXException } from "../errors"

/**
 * One tag for every cache derived from a credential's policy (runtime gate
 * and display). Invalidated after a policy replace and after the credential
 * is saved (switch, key) or removed.
 */
export const platformAiPolicyCacheTag = (credentialId: string): string =>
  `platform-ai-policy:${credentialId}`

/** Upper bound for a stale gate after a lost invalidation (best-effort tags). */
export const PLATFORM_AI_GATE_TTL_SECONDS = 30
/** Display caches (public catalog, picker, editor): stale only hides/shows. */
export const PLATFORM_AI_POLICY_DISPLAY_TTL_SECONDS = 60

export type PlatformAiModelGateReason =
  | "notConfigured"
  | "disabled"
  | "modelNotEnabled"

export type PlatformAiModelGate =
  | { ok: true; deductionMessages: number }
  | { ok: false; reason: PlatformAiModelGateReason }

/**
 * What the gate cache holds — no secret. A deleted credential is the
 * `{ exists: false }` sentinel because `withCache` never stores `null`.
 */
export type PlatformAiGateCacheValue =
  | { exists: true; enabled: boolean; deductionMessages: number | null }
  | { exists: false }

export const toModelGate = (
  value: PlatformAiGateCacheValue,
): PlatformAiModelGate => {
  if (!value.exists) {
    return { ok: false, reason: "notConfigured" }
  }
  if (!value.enabled) {
    return { ok: false, reason: "disabled" }
  }
  if (value.deductionMessages === null) {
    return { ok: false, reason: "modelNotEnabled" }
  }
  return { ok: true, deductionMessages: value.deductionMessages }
}

/** Save-time validation error: the model is not enabled on the platform key. */
export const aiPlatformModelNotEnabledException = (props: {
  model: string
  capability: PlatformAiCapability
  reason: PlatformAiModelGateReason
}): ChatbotXException => {
  const error = new ChatbotXException(
    `The model ${props.model} is not enabled for the platform AI key`,
    "aiPlatformModelNotEnabled",
    422,
  )
  error.data = {
    model: props.model,
    capability: props.capability,
    reason: props.reason,
  }
  return error
}

/** Save-time validation error: a key cannot be on without its required model. */
export const aiPlatformRequiredModelMissingException = (
  capability: PlatformAiCapability,
): ChatbotXException => {
  const error = new ChatbotXException(
    `Enable at least one ${capability} model before turning the platform AI key on`,
    "aiPlatformRequiredModelMissing",
    422,
  )
  error.data = { capability }
  return error
}

const rowKey = (row: Pick<PlatformAiPolicyRow, "model" | "capability">) =>
  `${row.capability}:${row.model}`

/**
 * Human-readable audit diff of a policy replace: every added, removed and
 * re-priced (model, capability) with the old and new deduction.
 */
export const describePolicyDiff = (
  previous: readonly PlatformAiPolicyRow[],
  next: readonly PlatformAiPolicyRow[],
): string[] => {
  const before = new Map(previous.map((row) => [rowKey(row), row]))
  const after = new Map(next.map((row) => [rowKey(row), row]))
  const changes: string[] = []
  for (const [key, row] of after) {
    const old = before.get(key)
    if (!old) {
      changes.push(`enabled ${key} at ${row.deductionMessages}`)
    } else if (old.deductionMessages !== row.deductionMessages) {
      changes.push(
        `${key}: ${old.deductionMessages} → ${row.deductionMessages}`,
      )
    }
  }
  for (const [key, row] of before) {
    if (!after.has(key)) {
      changes.push(`disabled ${key} (was ${row.deductionMessages})`)
    }
  }
  return changes
}
