import type { AdsConversionRuleUpdateValues } from "@chatbotx.io/database/repositories"
import type {
  AdsConversionChannel,
  adsConversionRuleModel,
} from "@chatbotx.io/database/schema"
import type { AdsConversionRuleModel } from "@chatbotx.io/database/types"
import { isOccurrenceTrigger } from "./occurrence-triggers"
import {
  assertRuleValue,
  assertSupportedTrigger,
  audienceFor,
  frequencyFor,
  mustCheckRuleValue,
  parseTrigger,
  type RuleTrigger,
} from "./rule-validation"
import type {
  CreateAdsConversionRuleInput,
  UpdateAdsConversionRuleInput,
} from "./schema"

/**
 * Who edits a rule: a signed-in member (browser or OAuth call), or an API token.
 * Omitting it (a legacy caller) leaves the audit columns untouched.
 */
export type RuleEditor = { kind: "member"; userId: string } | { kind: "api" }

/** The audit columns an edit writes: a token clears the member it replaces. */
export const editorColumns = (editor: RuleEditor) =>
  editor.kind === "member"
    ? { updatedById: editor.userId, updatedVia: "member" as const }
    : { updatedById: null, updatedVia: "api" as const }

const updatedOrExisting = <T>(updated: T | undefined, existing: T): T =>
  updated === undefined ? existing : updated

export function toInsertValues(
  input: CreateAdsConversionRuleInput,
  editor?: RuleEditor,
): Omit<typeof adsConversionRuleModel.$inferInsert, "id"> {
  const trigger = parseTrigger(input.trigger)
  assertSupportedTrigger(trigger, input.channel)
  const value = {
    valueSource: input.valueSource ?? "none",
    value: input.value ?? null,
    currency: input.currency ?? null,
  }
  if (
    mustCheckRuleValue({
      edit: input,
      trigger,
      eventOrTriggerChanged: true,
    })
  ) {
    assertRuleValue({
      eventType: input.eventType,
      triggerType: trigger.type,
      ...value,
    })
  }

  return {
    ...value,
    frequency: frequencyFor(trigger, input.frequency),
    audience: audienceFor(input.channel, input.audience),
    workspaceId: input.workspaceId,
    channel: input.channel,
    integrationWhatsappId: input.integrationWhatsappId ?? null,
    integrationFacebookAdsId: input.integrationFacebookAdsId ?? null,
    integrationMessengerId: input.integrationMessengerId ?? null,
    integrationInstagramId: input.integrationInstagramId ?? null,
    adAccountId: input.adAccountId ?? null,
    eventType: input.eventType,
    trigger,
    markAs: input.markAs ?? null,
    enabled: input.enabled ?? true,
    createdById: editor?.kind === "member" ? editor.userId : null,
    updatedById: editor?.kind === "member" ? editor.userId : null,
    updatedVia: editor ? editorColumns(editor).updatedVia : null,
  }
}

/**
 * The frequency an edit stores, or undefined to keep it. A rule moved to a
 * trigger without a frequency falls back to the default instead of keeping a
 * value that no longer applies.
 */
function updatedFrequency(
  input: UpdateAdsConversionRuleInput,
  effectiveTrigger: RuleTrigger,
  existing: AdsConversionRuleModel,
): AdsConversionRuleModel["frequency"] | undefined {
  const frequency = isOccurrenceTrigger(effectiveTrigger)
    ? input.frequency
    : frequencyFor(effectiveTrigger, input.frequency)
  return frequency === existing.frequency ? undefined : frequency
}

/**
 * The audience an edit stores, or undefined to keep it. The stored one is
 * checked too: a rule cannot move to a channel that cannot serve it.
 */
function updatedAudience(
  input: UpdateAdsConversionRuleInput,
  effectiveChannel: AdsConversionChannel,
  existing: AdsConversionRuleModel,
): AdsConversionRuleModel["audience"] | undefined {
  const audience = audienceFor(
    effectiveChannel,
    input.audience ?? existing.audience,
  )
  return audience === existing.audience ? undefined : audience
}

export function toUpdateValues(
  input: UpdateAdsConversionRuleInput,
  existing: AdsConversionRuleModel,
  effectiveChannel: AdsConversionChannel,
): AdsConversionRuleUpdateValues {
  const trigger =
    input.trigger === undefined ? undefined : parseTrigger(input.trigger)
  if (trigger) {
    assertSupportedTrigger(trigger, effectiveChannel)
  }
  const effectiveTrigger = trigger ?? parseTrigger(existing.trigger)
  const effectiveValueSource = input.valueSource ?? existing.valueSource
  const effectiveValue =
    effectiveValueSource === "fixed"
      ? updatedOrExisting(input.value, existing.value)
      : null
  const effectiveCurrency =
    effectiveValueSource === "fixed"
      ? updatedOrExisting(input.currency, existing.currency)
      : null
  if (
    mustCheckRuleValue({
      edit: input,
      trigger: effectiveTrigger,
      eventOrTriggerChanged:
        input.eventType !== undefined || input.trigger !== undefined,
      storedValueSource: existing.valueSource,
    })
  ) {
    assertRuleValue({
      eventType: input.eventType ?? existing.eventType,
      triggerType: effectiveTrigger.type,
      valueSource: effectiveValueSource,
      value: effectiveValue,
      currency: effectiveCurrency,
    })
  }

  return {
    valueSource: input.valueSource,
    value:
      input.valueSource !== undefined || input.value !== undefined
        ? effectiveValue
        : undefined,
    currency:
      input.valueSource !== undefined ||
      input.currency !== undefined ||
      (existing.valueSource !== "fixed" && existing.currency !== null)
        ? effectiveCurrency
        : undefined,
    frequency: updatedFrequency(input, effectiveTrigger, existing),
    audience: updatedAudience(input, effectiveChannel, existing),
    channel: input.channel,
    integrationWhatsappId: input.integrationWhatsappId,
    integrationFacebookAdsId: input.integrationFacebookAdsId,
    integrationMessengerId: input.integrationMessengerId,
    integrationInstagramId: input.integrationInstagramId,
    adAccountId: input.adAccountId,
    eventType: input.eventType,
    trigger,
    markAs: input.markAs,
    enabled: input.enabled,
  }
}
