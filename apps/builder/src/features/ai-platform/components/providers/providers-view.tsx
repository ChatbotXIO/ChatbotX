"use client"

import type { AiPlatformScopeConfig } from "@chatbotx.io/business/ai-platform"
import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
import { useState } from "react"
import type { AiPlatformScopeKind } from "../../schema/action"
import { MarkupCard } from "./markup-card"
import type { ModelTableIssues } from "./model-pricing-table"
import { PricingRulesCard } from "./pricing-rules-card"
import { ProviderDetail } from "./provider-detail"
import { ProviderList } from "./provider-list"
import { ProviderSummary } from "./provider-summary"

const NO_ISSUES: ModelTableIssues = { invalidModels: 0, noChatModel: false }

/** The provider shown first: the running one, else the first with a key. */
const defaultSelection = (
  config: AiPlatformScopeConfig,
): PlatformAiProvider | undefined =>
  (
    config.providers.find((provider) => provider.isActive) ??
    config.providers.find((provider) => provider.hasKey) ??
    config.providers[0]
  )?.provider

/**
 * The Providers & pricing sub-page: KPI row, then providers and markup on the
 * left and the selected provider's models on the right (one column on mobile).
 */
export function ProvidersView({
  scopeKind,
  config,
}: {
  scopeKind: AiPlatformScopeKind
  config: AiPlatformScopeConfig
}) {
  const [selected, setSelected] = useState(() => defaultSelection(config))
  const [issues, setIssues] = useState<ModelTableIssues>(NO_ISSUES)
  const selectedConfig = config.providers.find(
    (provider) => provider.provider === selected,
  )
  const running = config.providers.find((provider) => provider.isActive)

  return (
    <div className="flex flex-col gap-4">
      <ProviderSummary config={config} issues={issues} />
      <div className="grid items-start gap-4 lg:grid-cols-[320px_1fr]">
        <div className="flex flex-col gap-4">
          {selected && (
            <ProviderList
              onSelect={(provider) => {
                setIssues(NO_ISSUES)
                setSelected(provider)
              }}
              providers={config.providers}
              selected={selected}
            />
          )}
          <MarkupCard markupBps={config.markupBps} scopeKind={scopeKind} />
          <PricingRulesCard />
        </div>
        {selectedConfig && (
          <ProviderDetail
            config={selectedConfig}
            key={selectedConfig.provider}
            markupBps={config.markupBps}
            onIssuesChange={setIssues}
            runningProvider={running?.provider}
            scopeKind={scopeKind}
          />
        )}
      </div>
    </div>
  )
}
