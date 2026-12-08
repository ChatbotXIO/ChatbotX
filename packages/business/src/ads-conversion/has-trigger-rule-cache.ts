import { adsConversionRuleRepository } from "@chatbotx.io/database/repositories"
import type { AdsConversionRuleModel } from "@chatbotx.io/database/types"
import { invalidateCacheByTags, withCache } from "@chatbotx.io/redis"
import { logger } from "../logger"

// TTL of the "does this workspace have an enabled rule of this trigger type" gate
// in front of the post-commit occurrence sources that run on every inbound message
// or template send (contactReplied, templateSent, keyword). Rule mutations drop it
// (see invalidateHasTriggerRuleCache); a missed invalidation costs at most the
// negative TTL, kept short because a stale negative skips a real conversion.
// The in-transaction sources (tag, contact info, order) never use it.
const HAS_TRIGGER_RULE_CACHE_TTL_SECONDS = 60
const HAS_TRIGGER_RULE_NEGATIVE_CACHE_TTL_SECONDS = 10

const hasTriggerRuleTtlFor = (hasRule: boolean): number =>
  hasRule
    ? HAS_TRIGGER_RULE_CACHE_TTL_SECONDS
    : HAS_TRIGGER_RULE_NEGATIVE_CACHE_TTL_SECONDS

// One tag per workspace covers every trigger type, so any rule mutation drops them all.
const hasTriggerRuleCacheTag = (workspaceId: string): string =>
  `ads-conversion:has-trigger-rule:${workspaceId}`

/**
 * Cheap cached gate for the post-commit sources that run on every inbound
 * message or template send: whether the workspace has an enabled rule of this
 * trigger type. A workspace with none costs one Redis read. A newly enabled rule
 * is seen at once through the invalidation on every rule mutation, or within the
 * TTL if that invalidation is dropped.
 */
export function hasEnabledTriggerRule(input: {
  workspaceId: string
  triggerType: AdsConversionRuleModel["trigger"]["type"]
}): Promise<boolean> {
  return withCache(
    `ads-conversion:has-trigger-rule:${input.workspaceId}:${input.triggerType}`,
    async () =>
      (await adsConversionRuleRepository.listEnabledByTriggerType(input))
        .length > 0,
    {
      ttl: HAS_TRIGGER_RULE_CACHE_TTL_SECONDS,
      ttlFor: hasTriggerRuleTtlFor,
      tags: [hasTriggerRuleCacheTag(input.workspaceId)],
    },
  )
}

/** Best-effort: a Redis failure must not fail the rule mutation that already committed; the short TTL bounds the staleness. */
export async function invalidateHasTriggerRuleCache(
  workspaceId: string,
): Promise<void> {
  try {
    await invalidateCacheByTags([hasTriggerRuleCacheTag(workspaceId)])
  } catch (err) {
    logger.warn(
      { err, workspaceId },
      "Failed to invalidate the has-trigger-rule cache; rule mutation still applied",
    )
  }
}
