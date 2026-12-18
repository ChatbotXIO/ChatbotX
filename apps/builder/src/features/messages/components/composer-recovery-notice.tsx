"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { AlertTriangleIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { ConfirmDialog } from "@/components/confirm-dialog"
import type { ComposerRecovery } from "../lib/composer-draft"
import { AttachmentFace, useLocalPreviewUrls } from "./composer-attachment-tray"

type ComposerRecoveryNoticeProps = {
  recovery: ComposerRecovery
  onDiscard: () => void
  onSendAgain: () => void
}

/**
 * A message that may already have reached the customer (the page reloaded, or
 * the answer never came). Nothing is sent by itself: the agent checks the
 * conversation, then discards it or sends it again. Sending again reuses the
 * same uploads, so a copy that exists is refused instead of sent twice.
 */
export function ComposerRecoveryNotice({
  recovery,
  onDiscard,
  onSendAgain,
}: ComposerRecoveryNoticeProps) {
  const t = useTranslations("messages.attachments.recovery")
  const [isConfirmingDiscard, setIsConfirmingDiscard] = useState(false)
  const previewUrls = useLocalPreviewUrls(recovery.attachments)

  return (
    <div
      className="mx-2.5 mb-1 flex flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
      data-testid="composer-recovery-notice"
      role="alert"
    >
      <p className="flex items-start gap-2 font-medium text-destructive">
        <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>{t("message", { count: recovery.attachments.length })}</span>
      </p>
      {recovery.text.trim() !== "" && (
        <p className="line-clamp-2 break-words text-muted-foreground">
          {recovery.text}
        </p>
      )}
      {recovery.attachments.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {recovery.attachments.map((attachment) => (
            <li
              className="size-12 shrink-0 overflow-hidden rounded-md border bg-background"
              data-testid="composer-recovery-attachment"
              key={attachment.id}
              title={attachment.name}
            >
              <AttachmentFace
                attachment={attachment}
                imageSize={48}
                previewUrl={previewUrls[attachment.id]}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          onClick={() => setIsConfirmingDiscard(true)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("discard")}
        </Button>
        <Button onClick={onSendAgain} size="sm" type="button" variant="outline">
          {t("sendAgain")}
        </Button>
      </div>
      <ConfirmDialog
        confirmLabel={t("discard")}
        description={t("discardDescription")}
        destructive
        onConfirm={() => {
          setIsConfirmingDiscard(false)
          onDiscard()
        }}
        onOpenChange={setIsConfirmingDiscard}
        open={isConfirmingDiscard}
        title={t("discardTitle")}
      />
    </div>
  )
}
