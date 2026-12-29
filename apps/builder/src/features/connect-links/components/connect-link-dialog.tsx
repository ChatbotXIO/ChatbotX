"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Link2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import { ConnectLinkDetail } from "./connect-link-detail"
import { ConnectLinkList } from "./connect-link-list"

type ConnectLinkDialogProps = {
  workspaceId: string
}

/**
 * Settings > Channels: the standing links that let the owner of an Instagram,
 * TikTok, ... account connect it to this workspace without a login. It is
 * always offered: whether a channel can be connected by link right now is
 * decided on the server, per link.
 */
export function ConnectLinkDialog({ workspaceId }: ConnectLinkDialogProps) {
  const t = useTranslations("connectLinkDialog")
  const [open, setOpen] = useState(false)
  // `null` is the list; a link id is that link's detail.
  const [openLinkId, setOpenLinkId] = useState<string | null>(null)

  // The button that opened a view unmounts with it, so focus would fall to the
  // page behind the dialog: put it on the new view instead.
  const viewRef = useRef<HTMLDivElement>(null)
  const isFirstView = useRef(true)
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the view changes.
  useEffect(() => {
    if (isFirstView.current) {
      isFirstView.current = false
      return
    }
    viewRef.current?.focus()
  }, [openLinkId])

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) {
      setOpenLinkId(null)
    }
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogTrigger
        render={
          <Button size="sm" variant="outline">
            <Link2Icon />
            {t("button")}
          </Button>
        }
      />
      <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>
            {t("description")} {t("warning")}
          </DialogDescription>
        </DialogHeader>
        <div className="outline-none" ref={viewRef} tabIndex={-1}>
          {openLinkId ? (
            <ConnectLinkDetail
              linkId={openLinkId}
              onBack={() => setOpenLinkId(null)}
              workspaceId={workspaceId}
            />
          ) : (
            <ConnectLinkList
              onOpenLink={setOpenLinkId}
              workspaceId={workspaceId}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
