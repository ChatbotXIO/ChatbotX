import type { DatabaseClient } from "@chatbotx.io/database/client"
import {
  integrationFacebookAdsRepository,
  integrationInstagramRepository,
  integrationMessengerRepository,
  integrationWhatsappRepository,
} from "@chatbotx.io/database/repositories"
import type {
  AdsConversionChannel,
  AdsConversionRuleAudience,
} from "@chatbotx.io/database/schema"
import type { AdsConversionRuleModel } from "@chatbotx.io/database/types"
import { ChatbotXException } from "../errors"
import {
  ADS_INTEGRATION_FK_BY_CHANNEL,
  isAdsEligibleChannel,
} from "./channel-fields"
import { AdsConversionRuleError } from "./errors"
import { isOccurrenceTrigger } from "./occurrence-triggers"
import { supportedAudiencesByChannel } from "./rule-audience"
import { ruleTemplateSources } from "./rule-template-sources"
import { findRuleValueIssue, type RuleValueInput } from "./rule-value"
import {
  type AnyAdsConversionRuleTrigger,
  adsConversionRuleAnyTriggerSchema,
  type CreateAdsConversionRuleInput,
} from "./schema"

type RuleIntegrationInput = {
  channel: AdsConversionChannel
  integrationWhatsappId?: string | null
  integrationFacebookAdsId?: string | null
  integrationMessengerId?: string | null
  integrationInstagramId?: string | null
}

type RuleOwnershipInput = RuleIntegrationInput & {
  workspaceId: string
}

export type RuleTrigger = AnyAdsConversionRuleTrigger
// Every trigger type in the discriminated union has an evaluation path
// (templateSent has its own pipeline; the other occurrence triggers share
// evaluateConversionTrigger); `orderStatus` and `contactInfoProvided` have
// their own evaluators (`recordOrderOccurrences`, `recordContactInfoOccurrences`).
// This allowlist stays explicit — rather than just trusting
// the zod union — so a future trigger type added to the schema without its
// evaluation wired up yet fails loudly here instead of silently matching
// nothing. A test checks it is exhaustive over the union.
type SupportedRuleTriggerType = RuleTrigger["type"]
export const supportedRuleTriggerTypes: ReadonlySet<SupportedRuleTriggerType> =
  new Set<SupportedRuleTriggerType>([
    "templateSent",
    "tagApplied",
    "keywordMatched",
    "contactReplied",
    "orderStatus",
    "contactInfoProvided",
  ])

const channelConsistencyValidators = {
  whatsapp: (input: RuleIntegrationInput) =>
    Boolean(input.integrationWhatsappId) && !input.integrationFacebookAdsId,
  facebook: (input: RuleIntegrationInput) =>
    Boolean(input.integrationFacebookAdsId) && !input.integrationWhatsappId,
  // Live validators for messenger/instagram rule create/update (invoked via
  // assertIntegrationConsistency): exactly the matching channel's FK must be
  // set. Exhaustive over AdsConversionChannel by construction.
  messenger: (input: RuleIntegrationInput) =>
    Boolean(input.integrationMessengerId) &&
    !input.integrationWhatsappId &&
    !input.integrationFacebookAdsId &&
    !input.integrationInstagramId,
  instagram: (input: RuleIntegrationInput) =>
    Boolean(input.integrationInstagramId) &&
    !input.integrationWhatsappId &&
    !input.integrationFacebookAdsId &&
    !input.integrationMessengerId,
} satisfies Record<
  AdsConversionChannel,
  (input: RuleIntegrationInput) => boolean
>

export function assertIntegrationConsistency(input: RuleIntegrationInput) {
  if (channelConsistencyValidators[input.channel](input)) {
    return
  }

  throw new ChatbotXException(
    "Ads conversion rule integration must match the selected channel",
  )
}

const channelOwnershipValidators = {
  whatsapp: async (input: RuleOwnershipInput, tx?: DatabaseClient) => {
    if (!input.integrationWhatsappId) {
      return false
    }

    const integration =
      await integrationWhatsappRepository.findByIdForWorkspace(
        {
          id: input.integrationWhatsappId,
          workspaceId: input.workspaceId,
        },
        tx,
      )

    return Boolean(integration)
  },
  facebook: async (input: RuleOwnershipInput, tx?: DatabaseClient) => {
    if (!input.integrationFacebookAdsId) {
      return false
    }

    const integration =
      await integrationFacebookAdsRepository.findWorkspaceIntegration(
        {
          id: input.integrationFacebookAdsId,
          workspaceId: input.workspaceId,
        },
        tx,
      )

    return Boolean(integration)
  },
  // Live ownership checks for messenger/instagram rule create/update: the
  // referenced integration must belong to the workspace.
  messenger: async (input: RuleOwnershipInput, tx?: DatabaseClient) => {
    if (!input.integrationMessengerId) {
      return false
    }

    const integration =
      await integrationMessengerRepository.findWorkspaceIntegration(
        {
          id: input.integrationMessengerId,
          workspaceId: input.workspaceId,
        },
        tx,
      )

    return Boolean(integration)
  },
  instagram: async (input: RuleOwnershipInput, tx?: DatabaseClient) => {
    if (!input.integrationInstagramId) {
      return false
    }

    const integration =
      await integrationInstagramRepository.findWorkspaceIntegration(
        {
          id: input.integrationInstagramId,
          workspaceId: input.workspaceId,
        },
        tx,
      )

    return Boolean(integration)
  },
} satisfies Record<
  AdsConversionChannel,
  (input: RuleOwnershipInput, tx?: DatabaseClient) => Promise<boolean>
>

export async function assertIntegrationOwnership(
  input: RuleOwnershipInput,
  tx?: DatabaseClient,
) {
  if (await channelOwnershipValidators[input.channel](input, tx)) {
    return
  }

  throw new ChatbotXException(
    "Ads conversion rule integration was not found in this workspace",
  )
}

/**
 * A `templateSent` rule lists templates of the destination it reports to: a
 * template belongs to one WhatsApp number or Messenger Page, so one of another
 * destination (or a channel without templates) could never fire. Any other trigger
 * names none. Runs for every way a rule is saved (create, update, batch create).
 */
export async function assertTemplatesBelongToDestination(
  input: {
    trigger: RuleTrigger
    channel: AdsConversionChannel
  } & RuleIntegrationInput,
  tx?: DatabaseClient,
): Promise<void> {
  const { trigger, channel } = input
  if (trigger.type !== "templateSent") {
    return
  }
  const integrationId = isAdsEligibleChannel(channel)
    ? input[ADS_INTEGRATION_FK_BY_CHANNEL[channel]]
    : undefined
  const source = isAdsEligibleChannel(channel)
    ? ruleTemplateSources[channel]
    : undefined
  if (!(integrationId && source)) {
    throw new AdsConversionRuleError("templateNotInDestination")
  }
  const templateIds = [...new Set(trigger.templateIds)]
  const owned = await source.listOwnedIds({ integrationId, templateIds }, tx)
  if (owned.length !== templateIds.length) {
    throw new AdsConversionRuleError("templateNotInDestination")
  }
}

type RuleValueEdit = Pick<
  CreateAdsConversionRuleInput,
  "valueSource" | "value" | "currency"
>

const editsRuleValue = (input: RuleValueEdit): boolean =>
  input.valueSource !== undefined ||
  input.value !== undefined ||
  input.currency !== undefined

// Existing rules and clients (the builder UI, the public API) create and edit
// rules on the four occurrence triggers without ever naming a value source, and
// keep doing so: the value rules apply once a value input is supplied, and
// always for the newer triggers.
export function mustCheckRuleValue(input: {
  edit: RuleValueEdit
  trigger: RuleTrigger
  eventOrTriggerChanged: boolean
  storedValueSource?: AdsConversionRuleModel["valueSource"]
}): boolean {
  return (
    editsRuleValue(input.edit) ||
    (!isOccurrenceTrigger(input.trigger) && input.eventOrTriggerChanged) ||
    // A stored value must stay valid for the new event or trigger (a fixed
    // value cannot follow a rule to a Lead; an order total needs an order). A
    // stored `none` keeps today's behavior.
    (input.eventOrTriggerChanged &&
      input.storedValueSource !== undefined &&
      input.storedValueSource !== "none")
  )
}

export function assertRuleValue(input: RuleValueInput): void {
  const issue = findRuleValueIssue(input)
  if (issue) {
    throw new ChatbotXException(
      `Invalid conversion value setup: ${issue}`,
      issue,
      400,
    )
  }
}

/**
 * The frequency a rule on `trigger` is stored with. Only the occurrence
 * triggers (tag, keyword, reply, template) have one; naming it on an order or
 * contact-info rule is refused rather than silently ignored.
 */
export function frequencyFor(
  trigger: RuleTrigger,
  requested: CreateAdsConversionRuleInput["frequency"],
): AdsConversionRuleModel["frequency"] {
  if (isOccurrenceTrigger(trigger)) {
    return requested ?? "oncePerDay"
  }
  if (requested !== undefined) {
    throw new AdsConversionRuleError("frequencyNotSupported")
  }
  return "oncePerDay"
}

/** The audience a rule on `channel` is stored with; one the channel cannot serve is refused. */
export function audienceFor(
  channel: AdsConversionChannel,
  requested: AdsConversionRuleAudience | undefined,
): AdsConversionRuleAudience {
  const audience = requested ?? "adAttributed"
  if (!supportedAudiencesByChannel[channel].has(audience)) {
    throw new AdsConversionRuleError("audienceNotSupported")
  }
  return audience
}

export function parseTrigger(trigger: unknown): AnyAdsConversionRuleTrigger {
  return adsConversionRuleAnyTriggerSchema.parse(trigger)
}

// Channel × trigger-type allowlist (Phase 5 / Amendment A1 server-side
// guard — "never trust the client"): whatsapp/facebook/messenger allow every
// currently-supported trigger type; instagram excludes `templateSent`
// because no template entity/step exists for Instagram in ChatbotX or
// Meta's IG messaging surface (see Amendment A1). Checked in ADDITION to
// `supportedRuleTriggerTypes` above, not instead of it.
export const supportedTriggerTypesByChannel: Record<
  AdsConversionChannel,
  ReadonlySet<SupportedRuleTriggerType>
> = {
  whatsapp: supportedRuleTriggerTypes,
  facebook: supportedRuleTriggerTypes,
  messenger: supportedRuleTriggerTypes,
  instagram: new Set(
    [...supportedRuleTriggerTypes].filter((type) => type !== "templateSent"),
  ),
}

export function assertSupportedTrigger(
  trigger: RuleTrigger,
  channel: AdsConversionChannel,
): asserts trigger is Extract<RuleTrigger, { type: SupportedRuleTriggerType }> {
  if (
    !supportedRuleTriggerTypes.has(trigger.type as SupportedRuleTriggerType)
  ) {
    throw new ChatbotXException(
      `Ads conversion trigger type "${trigger.type}" is not supported yet`,
    )
  }

  if (
    !supportedTriggerTypesByChannel[channel].has(
      trigger.type as SupportedRuleTriggerType,
    )
  ) {
    throw new ChatbotXException(
      `Ads conversion trigger type "${trigger.type}" is not supported for channel "${channel}"`,
    )
  }
}
