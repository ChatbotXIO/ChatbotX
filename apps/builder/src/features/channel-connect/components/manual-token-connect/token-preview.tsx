"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import { CheckCircle2Icon, ChevronDownIcon } from "lucide-react"
import type { ReactNode } from "react"
import {
  useBrandedTranslator,
  useManualTokenMessages,
} from "../../hooks/use-manual-token-messages"
import type {
  ManualTokenConnectConfig,
  ManualTokenPreview,
} from "../../lib/manual-token-connect"
import {
  PermissionList,
  TokenExpiry,
  TokenExpiryWarning,
} from "./token-details"

function DetailRow({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-end font-medium">{children}</dd>
    </div>
  )
}

/** What the provider says about the pasted token, and the accounts it reaches. */
export function TokenPreview({
  config,
  preview,
}: {
  config: ManualTokenConnectConfig
  preview: ManualTokenPreview
}) {
  const t = useBrandedTranslator()
  const tm = useManualTokenMessages(config)
  const missing = preview.missingOptionalScopes

  return (
    <div className="space-y-3">
      <dl className="space-y-1.5 rounded-md border p-3">
        <DetailRow label={tm("preview.app")}>{preview.appId}</DetailRow>
        <DetailRow label={tm("preview.type")}>{tm("badge")}</DetailRow>
        <DetailRow label={tm("preview.expires")}>
          <TokenExpiry config={config} expiresAt={preview.tokenExpiresAt} />
        </DetailRow>
        <DetailRow label={tm("preview.required")}>
          {preview.grantedScopes === null ? (
            tm("preview.permissionsUnknown")
          ) : (
            <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
              <CheckCircle2Icon className="size-4" />
              {tm("preview.allGranted")}
            </span>
          )}
        </DetailRow>
      </dl>
      {missing.length > 0 ? (
        <Collapsible className="rounded-md border">
          <CollapsibleTrigger
            render={
              <button
                className="group flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left"
                type="button"
              />
            }
          >
            <span className="space-y-0.5">
              <span className="flex items-center gap-2 font-medium text-sm">
                {tm("preview.notGranted")}
                <Badge variant="secondary">{missing.length}</Badge>
              </span>
              <span className="block text-muted-foreground text-xs">
                {tm("preview.notGrantedHint")}
              </span>
            </span>
            <ChevronDownIcon className="mt-0.5 size-4 shrink-0 transition-transform group-aria-expanded:rotate-180" />
          </CollapsibleTrigger>
          <CollapsibleContent className="border-t px-3 py-3">
            <PermissionList config={config} scopes={missing} />
          </CollapsibleContent>
        </Collapsible>
      ) : null}
      <TokenExpiryWarning config={config} expiresAt={preview.tokenExpiresAt} />
      <div className="space-y-1.5">
        <p className="font-medium text-sm">{tm("pages.title")}</p>
        {preview.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tm("pages.empty")}</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {preview.items.map((item) => (
              <li
                className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-3 py-2"
                key={item.id}
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-sm">{item.name}</p>
                  <p className="text-muted-foreground text-xs">{item.id}</p>
                </div>
                <span
                  className={
                    item.selectable
                      ? "text-xs"
                      : "text-muted-foreground text-xs"
                  }
                >
                  {t(item.statusKey)}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-muted-foreground text-xs">{tm("pages.hint")}</p>
      </div>
    </div>
  )
}
