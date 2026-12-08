"use client"

import { useTranslations } from "next-intl"
import { type DisabledReason, disabledReasonKey } from "../lib/access"

/** The visible reason under a disabled button (a tooltip alone is invisible on touch screens). */
export function DisabledReasonHint({
  reason,
}: {
  reason: DisabledReason | null
}) {
  const t = useTranslations()
  if (!reason) {
    return null
  }
  return (
    <p className="text-muted-foreground text-xs">
      {t(disabledReasonKey[reason])}
    </p>
  )
}
