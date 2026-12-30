import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import { adsConversionRuleRepository } from "@chatbotx.io/database/repositories"
import type { adsConversionRuleModel } from "@chatbotx.io/database/schema"
import { ZodError } from "zod"
import { inboxOfDestinationKey } from "../conversions/destination-key"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { listMetaDestinations } from "../meta-conversions/destination"
import {
  MetaConversionsRequestError,
  metaConversionsErrorBody,
} from "../meta-conversions/errors"
import {
  ADS_INTEGRATION_FK_BY_CHANNEL,
  type AdsEligibleChannel,
  isAdsEligibleChannel,
  perChannelIntegrationIds,
  perChannelIntegrationIdsOrNull,
} from "./channel-fields"
import { adsConversionRuleErrorBody } from "./errors"
import { invalidateHasTriggerRuleCache } from "./has-trigger-rule-cache"
import { supportedAudiencesByChannel } from "./rule-audience"
import {
  type RuleDestination,
  resolveRuleDestination,
} from "./rule-destination"
import { ruleEquivalenceKey } from "./rule-equivalence"
import {
  type RuleSuggestion,
  starterSuggestionsFor,
  suggestFromOtherDestinations,
} from "./rule-suggestions"
import {
  assertIntegrationConsistency,
  assertTemplatesBelongToDestination,
  supportedTriggerTypesByChannel,
} from "./rule-validation"
import { type RuleEditor, toInsertValues } from "./rule-values"
import {
  adsConversionRuleAnyTriggerSchema,
  type BatchCreateAdsConversionRulesInput,
  batchCreateAdsConversionRulesInput,
  createAdsConversionRuleInput,
  type SuggestAdsConversionRulesBatchInput,
  type SuggestAdsConversionRulesInput,
  suggestAdsConversionRulesBatchInput,
  suggestAdsConversionRulesInput,
} from "./schema"

/** One destination's outcome of a batch create. */
export type BatchRuleResult = {
  destinationKey: string
  status: "created" | "alreadyExists" | "wouldCreate" | "rejected"
  /** The new rule, or the equivalent rule already there; none for `wouldCreate`. */
  ruleId?: string
  error?: { code: string; message: string }
}

/**
 * Creates one independent rule per named destination. A convenience, not a
 * group: each rule is edited, toggled and deleted on its own afterwards, and
 * destinations connected later are not enrolled.
 *
 * Per destination the equivalence check and the insert share one transaction
 * under an advisory lock on the destination key, so two concurrent identical
 * batches yield one rule per destination and a retry reports `alreadyExists`.
 * A destination that is unknown, of another workspace, unsupported or not
 * connected is `rejected` without touching the others.
 */
export async function batchCreate(
  input: BatchCreateAdsConversionRulesInput,
  editor?: RuleEditor,
): Promise<BatchRuleResult[]> {
  const parsed = batchCreateAdsConversionRulesInput.parse(input)
  const results: BatchRuleResult[] = []
  for (const destinationKey of parsed.destinationKeys) {
    results.push(
      await createOnDestination({
        workspaceId: parsed.workspaceId,
        rule: parsed.rule,
        destinationKey,
        editor,
        dryRun: parsed.dryRun,
      }).catch((error: unknown): BatchRuleResult => {
        // One destination failing never stops the others.
        logger.error(
          { err: error, workspaceId: parsed.workspaceId, destinationKey },
          "ads-conversion: a batch destination failed",
        )
        return {
          destinationKey,
          status: "rejected",
          error: adsConversionRuleErrorBody("destinationFailed"),
        }
      }),
    )
  }
  return results
}

async function createOnDestination(input: {
  workspaceId: string
  rule: BatchCreateAdsConversionRulesInput["rule"]
  destinationKey: string
  editor?: RuleEditor
  dryRun?: boolean
}): Promise<BatchRuleResult> {
  const { destinationKey } = input
  const rejected = (error: {
    code: string
    message: string
  }): BatchRuleResult => ({ destinationKey, status: "rejected", error })
  const destination = await resolveRuleDestination(input)
  if (!destination) {
    return rejected(metaConversionsErrorBody("destinationNotFound"))
  }
  if (!destination.connected) {
    return rejected(metaConversionsErrorBody("destinationNotConnected"))
  }

  let values: Omit<typeof adsConversionRuleModel.$inferInsert, "id">
  try {
    values = toInsertValues(
      createAdsConversionRuleInput.parse({
        ...input.rule,
        workspaceId: input.workspaceId,
        channel: destination.channel,
        ...perChannelIntegrationIdsOrNull(
          destination.channel,
          destination.integrationId,
        ),
      }),
      input.editor,
    )
    assertIntegrationConsistency(values)
    await assertTemplatesBelongToDestination({
      ...values,
      trigger: input.rule.trigger,
      channel: destination.channel,
    })
  } catch (error) {
    if (error instanceof ChatbotXException) {
      return rejected({ code: error.code, message: error.message })
    }
    if (error instanceof ZodError) {
      return rejected(adsConversionRuleErrorBody("invalidRule"))
    }
    throw error
  }

  const wanted = ruleEquivalenceKey({
    eventType: values.eventType,
    trigger: values.trigger,
    valueSource: values.valueSource ?? "none",
    value: values.value ?? null,
    currency: values.currency ?? null,
    frequency: values.frequency ?? "oncePerDay",
    audience: values.audience ?? "adAttributed",
  })
  const place = async (tx: DatabaseClient): Promise<BatchRuleResult> => {
    const existing = await adsConversionRuleRepository.listByWorkspace(
      input.workspaceId,
      {
        channel: destination.channel,
        ...perChannelIntegrationIds(
          destination.channel,
          destination.integrationId,
        ),
      },
      tx,
    )
    const equivalent = existing.find(
      (rule) => ruleEquivalenceKey(rule) === wanted,
    )
    if (equivalent) {
      return {
        destinationKey,
        status: "alreadyExists" as const,
        ruleId: equivalent.id,
      }
    }
    if (input.dryRun) {
      return { destinationKey, status: "wouldCreate" as const }
    }
    const created = await adsConversionRuleRepository.create(values, tx)
    return {
      destinationKey,
      status: "created" as const,
      ruleId: created.id,
    }
  }
  // A preview only reads: no lock, no write.
  if (input.dryRun) {
    return await place(db)
  }
  const result = await db.transaction(async (tx) => {
    // The canonical key, not the caller's spelling: `meta:messenger:0123` and
    // `meta:messenger:123` name one destination and must take one lock.
    await adsConversionRuleRepository.lockDestination(
      destination.destinationKey,
      tx,
    )
    return await place(tx)
  })
  if (result.status === "created") {
    await invalidateHasTriggerRuleCache(input.workspaceId)
  }
  return result
}

/**
 * Rules the workspace's OTHER destinations use, for a destination that has
 * none of them yet: grouped by the same equivalence key duplicate prevention
 * uses, most used first (at most 10), without what the target already has and
 * without triggers that cannot run on its channel. A workspace with nothing to
 * suggest gets the starter rules. Nothing is ever applied by this call.
 */
export async function suggestRulesForDestination(
  input: SuggestAdsConversionRulesInput,
): Promise<RuleSuggestion[]> {
  const parsed = suggestAdsConversionRulesInput.parse(input)
  const [only] = await suggestRulesForDestinations({
    workspaceId: parsed.workspaceId,
    destinationKeys: [parsed.destinationKey],
  })
  if (!only?.suggestions) {
    throw new MetaConversionsRequestError("destinationNotFound")
  }
  return only.suggestions
}

/** The suggestions of one destination of a batch; `null` when its key names no destination of the workspace. */
type DestinationRuleSuggestions = {
  destinationKey: string
  suggestions: RuleSuggestion[] | null
}

/** Inbox ids compare as numbers: `meta:messenger:0123` and `meta:messenger:123` name one inbox. */
const LEADING_ZEROS = /^0+(?=\d)/
const canonicalInboxId = (id: string): string => id.replace(LEADING_ZEROS, "")

/** `<channel>:<integration id>`, the form the rule repository reports a destination in. */
const ruleDestinationRef = (
  channel: AdsEligibleChannel,
  integrationId: string,
): string => `${channel}:${integrationId}`

/**
 * `suggestRulesForDestination` for up to 50 destinations in a fixed number of
 * reads however many keys: the workspace's destinations (resolving every key
 * in memory), its rules and the enabled configurations of its connected
 * destinations are each read once and split per destination here.
 */
export async function suggestRulesForDestinations(
  input: SuggestAdsConversionRulesBatchInput,
): Promise<DestinationRuleSuggestions[]> {
  const parsed = suggestAdsConversionRulesBatchInput.parse(input)
  const { workspaceId } = parsed
  const destinations = await listMetaDestinations(workspaceId)

  const connectedIntegrationIds = {
    integrationWhatsappId: [] as string[],
    integrationMessengerId: [] as string[],
    integrationInstagramId: [] as string[],
  }
  for (const other of destinations) {
    if (
      other.connection === "connected" &&
      isAdsEligibleChannel(other.channel)
    ) {
      connectedIntegrationIds[
        ADS_INTEGRATION_FK_BY_CHANNEL[other.channel]
      ].push(other.integrationId)
    }
  }
  const resolve = (destinationKey: string): RuleDestination | null => {
    const inbox = inboxOfDestinationKey(destinationKey)
    const found = inbox
      ? destinations.find(
          (destination) =>
            destination.channel === inbox.channel &&
            canonicalInboxId(destination.inboxId) ===
              canonicalInboxId(inbox.inboxId),
        )
      : undefined
    return found && isAdsEligibleChannel(found.channel)
      ? {
          destinationKey: found.destinationKey,
          channel: found.channel,
          integrationId: found.integrationId,
          connected: found.connection === "connected",
        }
      : null
  }
  const resolved = parsed.destinationKeys.map((destinationKey) => ({
    destinationKey,
    destination: resolve(destinationKey),
  }))
  if (!resolved.some(({ destination }) => destination)) {
    return resolved.map(({ destinationKey }) => ({
      destinationKey,
      suggestions: null,
    }))
  }

  const targetRefs = new Set(
    resolved.flatMap(({ destination }) =>
      destination
        ? [ruleDestinationRef(destination.channel, destination.integrationId)]
        : [],
    ),
  )
  const rules = await adsConversionRuleRepository.listByWorkspace(workspaceId)
  const ownKeysByDestination = new Map<string, Set<string>>()
  for (const rule of rules) {
    if (!isAdsEligibleChannel(rule.channel)) {
      continue
    }
    const integrationId = rule[ADS_INTEGRATION_FK_BY_CHANNEL[rule.channel]]
    if (!integrationId) {
      continue
    }
    const ref = ruleDestinationRef(rule.channel, integrationId)
    // A stored trigger that no longer parses is skipped, as the grouping
    // does, so one bad row never fails the suggestions of every destination.
    if (
      !(
        targetRefs.has(ref) &&
        adsConversionRuleAnyTriggerSchema.safeParse(rule.trigger).success
      )
    ) {
      continue
    }
    const keys = ownKeysByDestination.get(ref) ?? new Set<string>()
    keys.add(ruleEquivalenceKey(rule))
    ownKeysByDestination.set(ref, keys)
  }
  // A target's own configurations are dropped after the read, so widen the
  // group cap by the most a single target can lose.
  const ownGroupsMax = Math.max(
    0,
    ...[...ownKeysByDestination.values()].map((keys) => keys.size),
  )
  const groups = await adsConversionRuleRepository.listEnabledRuleGroups({
    workspaceId,
    connectedIntegrationIds,
    extraLimit: ownGroupsMax,
  })

  return resolved.map(({ destinationKey, destination }) => {
    if (!destination) {
      return { destinationKey, suggestions: null }
    }
    const ref = ruleDestinationRef(
      destination.channel,
      destination.integrationId,
    )
    const filter = {
      ownKeys: ownKeysByDestination.get(ref) ?? new Set<string>(),
      supportedTriggerTypes:
        supportedTriggerTypesByChannel[destination.channel],
      supportedAudiences: supportedAudiencesByChannel[destination.channel],
    }
    const suggestions = suggestFromOtherDestinations(
      groups.flatMap((group) => {
        const others = group.destinations.filter((other) => other !== ref)
        return others.length > 0 ? [{ ...group, destinations: others }] : []
      }),
      filter,
    )
    return {
      destinationKey,
      suggestions:
        suggestions.length > 0 ? suggestions : starterSuggestionsFor(filter),
    }
  })
}
