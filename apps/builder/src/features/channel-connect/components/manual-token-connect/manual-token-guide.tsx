"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import { ChevronDownIcon, CopyIcon } from "lucide-react"
import { useClipboard } from "@/hooks/use-clipboard"
import {
  useBrandedTranslator,
  useManualTokenMessages,
} from "../../hooks/use-manual-token-messages"
import type { ManualTokenConnectConfig } from "../../lib/manual-token-connect"

type ConfigProp = { config: ManualTokenConnectConfig }

function ScopeGroup({
  config,
  scopes,
  title,
}: ConfigProp & { scopes: readonly string[]; title: string }) {
  const t = useBrandedTranslator()

  return (
    <div className="space-y-1.5">
      <p className="font-medium text-xs">{title}</p>
      <ul className="grid gap-1.5 sm:grid-cols-2">
        {scopes.map((scope) => {
          const featureKey = config.scopes.featureKeys[scope]
          return (
            <li
              className="flex flex-col rounded-md border px-2 py-1"
              key={scope}
            >
              <code className="break-all text-xs">{scope}</code>
              {featureKey ? (
                <span className="text-muted-foreground text-xs">
                  {t(featureKey)}
                </span>
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/**
 * The permissions to tick when generating the token, a Copy button for the
 * required ones, and an optional list of more permissions so the person never
 * has to regenerate the token later.
 */
function ScopeGuide({ config }: ConfigProp) {
  const t = useBrandedTranslator()
  const tm = useManualTokenMessages(config)
  const { handleCopy } = useClipboard()
  const { required, groups } = config.scopes

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {required.map((scope) => (
          <Badge key={scope} variant="secondary">
            <code>{scope}</code>
          </Badge>
        ))}
        <Button
          onClick={() => handleCopy(required.join(","))}
          size="sm"
          type="button"
          variant="outline"
        >
          <CopyIcon className="size-3" />
          {tm("permissions.copy")}
        </Button>
      </div>
      <Collapsible className="rounded-md border">
        <CollapsibleTrigger
          render={
            <button
              className="group flex w-full items-center justify-between gap-2 px-3 py-2 text-left font-medium text-xs"
              type="button"
            />
          }
        >
          {tm("permissions.advancedTitle")}
          <ChevronDownIcon className="size-4 transition-transform group-aria-expanded:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-3 border-t px-3 py-3">
          <p className="text-muted-foreground text-xs">
            {tm("permissions.advancedDescription")}
          </p>
          {groups.map((group) => (
            <ScopeGroup
              config={config}
              key={group.titleKey}
              scopes={group.scopes}
              title={t(group.titleKey)}
            />
          ))}
          <p className="text-muted-foreground text-xs">
            {tm("permissions.notListed")}
          </p>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

/** The numbered setup steps of a channel's manual connect, with the permission chips where its config asks for them. */
export function ManualTokenGuide({ config }: ConfigProp) {
  const t = useBrandedTranslator()

  return (
    <div className="space-y-2">
      <p className="font-medium text-sm">{t(config.guide.titleKey)}</p>
      <ol className="flex list-none flex-col gap-3">
        {config.guide.steps.map((step, index) => (
          <li className="flex items-start gap-3" key={step.messageKey}>
            <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground text-xs">
              {index + 1}
            </span>
            <div className="min-w-0 flex-1 space-y-2 text-sm">
              <p>{t(step.messageKey)}</p>
              {step.showScopes ? <ScopeGuide config={config} /> : null}
            </div>
          </li>
        ))}
      </ol>
    </div>
  )
}
