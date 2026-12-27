"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import type { AiPlatformScopeConfig } from "@chatbotx.io/business/ai-platform"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { formatAiCredit } from "@/lib/ai-credit-format"
import {
  type ModelType,
  modelTypeKeys,
  modelTypes,
  typesOf,
} from "../../lib/model-types"
import { BPS_PER_UNIT, markupExample } from "../../lib/usd"
import { MetricCard, MetricGrid } from "../metric-card"
import type { ModelTableIssues } from "./model-pricing-table"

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
  const locale = useLocale()
  const example = markupExample(config.markupBps)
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
          cost: format.number(example.cost, {
            style: "currency",
            currency: "USD",
            maximumFractionDigits: 0,
          }),
          credits: formatAiCredit(String(example.credits), locale),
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
