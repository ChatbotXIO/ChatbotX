"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"
import type { BroadcastContentSetState } from "@/features/integration-messenger/message-templates/lib/content-sets"

type MessengerContentSetStatusProps = {
  state: BroadcastContentSetState
  /** Puts the template's default content set back on this card. */
  onRestore: () => void
}

/** Status colors, readable in both themes: green filled, indigo edited, amber missing values, slate default used. */
const statusClass = {
  autoFilled:
    "border-transparent bg-green-100 text-green-800 dark:bg-green-500/15 dark:text-green-300",
  edited:
    "border-transparent bg-indigo-100 text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-300",
  remaining:
    "border-transparent bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  setMissing:
    "border-transparent bg-slate-200 text-slate-800 dark:bg-slate-500/20 dark:text-slate-300",
} as const

/** "Đã tự điền" / "Đã sửa tay" / "Còn N ô cần điền", with the restore link once edited. */
export function MessengerContentSetStatus({
  state,
  onRestore,
}: MessengerContentSetStatusProps) {
  const t = useTranslations()
  if (
    state.origin === null &&
    state.remaining === 0 &&
    !state.usedDefaultInstead
  ) {
    return null
  }
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {state.origin === "autoFilled" && (
        <Badge className={statusClass.autoFilled} variant="secondary">
          {t("messenger.messageTemplate.contentSets.broadcast.autoFilled")}
        </Badge>
      )}
      {state.origin === "edited" && (
        <Badge className={statusClass.edited} variant="outline">
          {t("messenger.messageTemplate.contentSets.broadcast.edited")}
        </Badge>
      )}
      {state.usedDefaultInstead && (
        <Badge className={statusClass.setMissing} variant="outline">
          {t("messenger.messageTemplate.contentSets.broadcast.setMissing")}
        </Badge>
      )}
      {state.remaining > 0 && (
        <Badge className={statusClass.remaining} variant="outline">
          {t("messenger.messageTemplate.contentSets.broadcast.remaining", {
            count: state.remaining,
          })}
        </Badge>
      )}
      {state.origin === "edited" && (
        <Button
          className="h-auto p-0 text-xs"
          onClick={onRestore}
          type="button"
          variant="link"
        >
          {t("messenger.messageTemplate.contentSets.broadcast.restore")}
        </Button>
      )}
    </div>
  )
}
