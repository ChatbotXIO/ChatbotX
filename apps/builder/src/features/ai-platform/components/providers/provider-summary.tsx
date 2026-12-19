"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import type { AiPlatformScopeConfig } from "@chatbotx.io/business/ai-platform"
import { useFormatter, useTranslations } from "next-intl"
import {
  type ModelType,
  modelTypeKeys,
  modelTypes,
  typesOf,
} from "../../lib/model-types"
import { MetricCard, MetricGrid } from "../metric-card"
import type { ModelTableIssues } from "./model-pricing-table"

/** The cost price the markup figure is shown for, and 1 credit = $0.001. */
const EXAMPLE_COST_USD = 100
const CREDITS_PER_USD = 1000
const BPS_PER_UNIT = 10_000

/**
 * Four figures of the configuration: the running provider, the markup, the
 * running provider's enabled models by type, and what needs attention
 * (reported by the model table of the selected provider, plus a missing
 * running provider).
 */
export function ProviderSummary({
  config,
  issues,
}: {
  config: AiPlatformScopeConfig
  issues: ModelTableIssues
}) {
  const t = useTranslations()
  const format = useFormatter()
  const running = config.providers.find((provider) => provider.isActive)

  const typeCounts = new Map<ModelType, number>()
  for (const { model } of running?.models ?? []) {
    if (!running) {
      break
    }
    for (const type of typesOf(
      running.entries.find((entry) => entry.model === model)?.capabilities ??
        [],
    )) {
      typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1)
    }
  }
  const typeBreakdown = modelTypes
    .filter((type) => typeCounts.has(type))
    .map((type) =>
      t("aiPlatform.summary.typeCount", {
        type: t(modelTypeKeys[type]),
        count: format.number(typeCounts.get(type) ?? 0),
      }),
    )
    .join(" · ")

  let attentionCount = issues.invalidModels
  let attentionValue = t("aiPlatform.summary.modelCount", {
    count: issues.invalidModels,
  })
  let attentionHint = t("aiPlatform.summary.missingPriceHint")
  if (issues.invalidModels === 0) {
    attentionCount = (running ? 0 : 1) + (issues.noChatModel ? 1 : 0)
    attentionValue = format.number(attentionCount)
    if (!running) {
      attentionHint = t("aiPlatform.summary.noRunningHint")
    } else if (issues.noChatModel) {
      attentionHint = t("aiPlatform.summary.noChatHint")
    } else {
      attentionHint = t("aiPlatform.summary.allGood")
    }
  }

  return (
    <MetricGrid>
      <MetricCard
        hint={
          running?.updatedAt
            ? t("aiPlatform.summary.keySavedOn", {
                date: format.dateTime(running.updatedAt, {
                  dateStyle: "medium",
                }),
              })
            : undefined
        }
        label={t("aiPlatform.summary.runningProvider")}
        tone={running ? "default" : "warning"}
        value={
          running
            ? aiProviderLabels[running.provider]
            : t("aiPlatform.header.noRunningProvider")
        }
      />
      <MetricCard
        hint={t("aiPlatform.summary.markupExample", {
          cost: format.number(EXAMPLE_COST_USD, {
            style: "currency",
            currency: "USD",
            maximumFractionDigits: 0,
          }),
          credits: format.number(
            (EXAMPLE_COST_USD *
              CREDITS_PER_USD *
              (BPS_PER_UNIT + config.markupBps)) /
              BPS_PER_UNIT,
          ),
        })}
        label={t("aiPlatform.summary.markup")}
        value={format.number(config.markupBps / BPS_PER_UNIT, {
          style: "percent",
          maximumFractionDigits: 2,
        })}
      />
      <MetricCard
        hint={
          running ? (
            <>
              {t("aiPlatform.summary.enabledOf", {
                total: running.entries.length,
              })}
              {typeBreakdown && <span className="block">{typeBreakdown}</span>}
            </>
          ) : undefined
        }
        label={t("aiPlatform.summary.enabledModels")}
        value={format.number(running?.models.length ?? 0)}
      />
      <MetricCard
        hint={attentionHint}
        label={t("aiPlatform.summary.needsAttention")}
        tone={attentionCount > 0 ? "warning" : "default"}
        value={attentionValue}
      />
    </MetricGrid>
  )
}
