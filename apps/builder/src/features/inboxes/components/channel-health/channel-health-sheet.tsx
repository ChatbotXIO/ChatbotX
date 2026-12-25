"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@chatbotx.io/ui/components/ui/sheet"
import { ActivityIcon } from "lucide-react"
import { useParams } from "next/navigation"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { ChannelHealthPanel } from "./channel-health-panel"

/**
 * The "Health" icon button of a channel settings row. The panel (and its channel
 * read) mounts only while the sheet is open. `children` adds a channel's own
 * section under the checks (mounted with the panel).
 */
export function ChannelHealthSheet({
  inboxId,
  children,
}: {
  inboxId: string | null | undefined
  children?: ReactNode
}) {
  const t = useTranslations("channelHealth")
  const { workspaceId } = useParams<{ workspaceId: string }>()
  if (!inboxId) {
    return null
  }

  return (
    <Sheet>
      {/* Icon only: the row already carries several labelled actions. */}
      <SheetTrigger
        render={
          <Button
            aria-label={t("open")}
            className="text-muted-foreground hover:text-foreground"
            size="icon-sm"
            title={t("open")}
            variant="ghost"
          />
        }
      >
        <ActivityIcon aria-hidden className="size-4" />
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{t("title")}</SheetTitle>
          <SheetDescription>{t("description")}</SheetDescription>
        </SheetHeader>
        <div className="space-y-6 px-4 pb-6">
          <ChannelHealthPanel inboxId={inboxId} workspaceId={workspaceId} />
          {children}
        </div>
      </SheetContent>
    </Sheet>
  )
}
