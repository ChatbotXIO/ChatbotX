"use client"

import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { type ReactNode, useId } from "react"
import {
  useBrandedTranslator,
  useManualTokenMessages,
} from "../../hooks/use-manual-token-messages"
import type {
  ManualTokenConnectConfig,
  ManualTokenUpdate,
  ManualTokenUpdateItem,
} from "../../lib/manual-token-connect"
import {
  PermissionList,
  TokenExpiry,
  TokenExpiryWarning,
} from "./token-details"

function ResultRow({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <div className="space-y-1">
      <dt className="text-muted-foreground text-sm">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  )
}

type DryRunResultProps = {
  config: ManualTokenConnectConfig
  result: ManualTokenUpdate
  /** The account being updated, as the dry run reports it (absent when the token does not list it). */
  target: ManualTokenUpdateItem | undefined
  alsoOthers: boolean
  onAlsoOthersChange: (value: boolean) => void
}

/** What a dry run says would happen: the app, the account, the permission changes, and the opt-in for the token owner's other accounts. */
export function DryRunResult({
  config,
  result,
  target,
  alsoOthers,
  onAlsoOthersChange,
}: DryRunResultProps) {
  const t = useBrandedTranslator()
  const tm = useManualTokenMessages(config)
  const checkboxId = useId()
  const updatableOthers = result.items.filter(
    (item) => item !== target && item.updated,
  )
  let assignedText: string
  if (target?.updated) {
    assignedText = tm("update.yes")
  } else if (target) {
    assignedText = t(target.statusKey)
  } else {
    assignedText = tm("update.no")
  }
  const permissions = target?.permissions
  const granted = permissions?.granted ?? null

  return (
    <div className="space-y-3">
      <dl className="space-y-2 rounded-md border p-3">
        <ResultRow label={tm("update.sameApp")}>
          {tm("update.appMatches", { appId: result.appId })}
        </ResultRow>
        <ResultRow label={tm("preview.expires")}>
          <TokenExpiry config={config} expiresAt={result.tokenExpiresAt} />
        </ResultRow>
        <ResultRow label={tm("update.pageAssigned")}>{assignedText}</ResultRow>
        {permissions?.added && permissions.added.length > 0 ? (
          <ResultRow label={tm("update.newlyGranted")}>
            <PermissionList config={config} scopes={permissions.added} />
          </ResultRow>
        ) : null}
        {permissions?.removed && permissions.removed.length > 0 ? (
          <ResultRow label={tm("update.noLongerGranted")}>
            <PermissionList config={config} scopes={permissions.removed} />
          </ResultRow>
        ) : null}
        {granted === null ? (
          <ResultRow label={tm("update.permissions")}>
            {tm("update.permissionsUnknown")}
          </ResultRow>
        ) : null}
        {permissions && permissions.stillMissing.length > 0 ? (
          <ResultRow label={tm("update.stillMissing")}>
            <PermissionList config={config} scopes={permissions.stillMissing} />
          </ResultRow>
        ) : null}
      </dl>
      <TokenExpiryWarning config={config} expiresAt={result.tokenExpiresAt} />
      {updatableOthers.length > 0 ? (
        <div className="flex items-start gap-2">
          <Checkbox
            checked={alsoOthers}
            className="mt-0.5"
            id={checkboxId}
            onCheckedChange={(checked) => onAlsoOthersChange(checked === true)}
          />
          <Label className="cursor-pointer font-normal" htmlFor={checkboxId}>
            {tm("update.alsoOthers", { count: updatableOthers.length })}
          </Label>
        </div>
      ) : null}
    </div>
  )
}

/** The per-account outcomes of a save. */
export function SavedResult({ result }: { result: ManualTokenUpdate }) {
  const t = useBrandedTranslator()

  return (
    <ul className="divide-y rounded-md border">
      {result.items.map((item) => (
        <li className="space-y-0.5 px-3 py-2" key={item.id}>
          <p className="font-medium text-sm">{item.name}</p>
          <p
            className={
              item.updated
                ? "text-muted-foreground text-xs"
                : "text-destructive text-xs"
            }
          >
            {t(item.statusKey)}
          </p>
        </li>
      ))}
    </ul>
  )
}
