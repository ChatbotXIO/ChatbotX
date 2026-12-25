"use client"

import { AlertTriangleIcon } from "lucide-react"
import { useFormatter } from "next-intl"
import {
  useBrandedTranslator,
  useManualTokenMessages,
} from "../../hooks/use-manual-token-messages"
import type { ManualTokenConnectConfig } from "../../lib/manual-token-connect"

const MILLISECONDS_PER_SECOND = 1000
const NEVER_EXPIRES = 0

type ConfigProp = { config: ManualTokenConnectConfig }

/** When a pasted token expires: 0 never, null that the provider did not say, else the date. */
export function TokenExpiry({
  config,
  expiresAt,
}: ConfigProp & { expiresAt: number | null }) {
  const tm = useManualTokenMessages(config)
  const format = useFormatter()

  if (expiresAt === null) {
    return <>{tm("preview.expiresUnknown")}</>
  }
  if (expiresAt === NEVER_EXPIRES) {
    return <>{tm("preview.expiresNever")}</>
  }
  return (
    <>
      {format.dateTime(new Date(expiresAt * MILLISECONDS_PER_SECOND), {
        dateStyle: "medium",
        timeStyle: "short",
      })}
    </>
  )
}

/** Warns that a token which expires cannot be refreshed: nothing for "never" or "not reported". */
export function TokenExpiryWarning({
  config,
  expiresAt,
}: ConfigProp & { expiresAt: number | null }) {
  const tm = useManualTokenMessages(config)

  if (expiresAt === null || expiresAt === NEVER_EXPIRES) {
    return null
  }
  return (
    <p
      className="flex items-start gap-2 text-amber-700 text-xs dark:text-amber-400"
      role="alert"
    >
      <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
      {tm("preview.expiresWarning")}
    </p>
  )
}

/** Permissions as the feature each one turns on, with the permission name under it. */
export function PermissionList({
  config,
  scopes,
}: ConfigProp & { scopes: readonly string[] }) {
  const t = useBrandedTranslator()

  return (
    <ul className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
      {scopes.map((scope) => {
        const featureKey = config.scopes.featureKeys[scope]
        return (
          <li className="min-w-0" key={scope}>
            {featureKey ? <p className="text-sm">{t(featureKey)}</p> : null}
            <code className="break-all text-muted-foreground text-xs">
              {scope}
            </code>
          </li>
        )
      })}
    </ul>
  )
}
