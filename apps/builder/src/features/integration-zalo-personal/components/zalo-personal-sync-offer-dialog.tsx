"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { useTranslations } from "next-intl"

/**
 * Asks whether to sync a channel's old messages, saying up front that it
 * needs a proxy in Vietnam and that the proxy then carries all of the
 * channel's messages. Shown after a new account connects, and when a channel
 * without a proxy asks for its old messages.
 */
export function ZaloPersonalSyncOfferDialog({
  open,
  onSkip,
  onSync,
}: {
  open: boolean
  onSkip: () => void
  onSync: () => void
}) {
  const t = useTranslations()
  return (
    <Dialog onOpenChange={(next) => !next && onSkip()} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("zaloPersonal.syncOffer.title")}</DialogTitle>
          <DialogDescription>
            {t("zaloPersonal.syncOffer.description")}
          </DialogDescription>
        </DialogHeader>
        <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
          <AlertDescription className="text-sm">
            {t("zaloPersonal.syncOffer.proxyNote")}
          </AlertDescription>
        </Alert>
        <DialogFooter>
          <Button onClick={onSkip} variant="ghost">
            {t("zaloPersonal.syncOffer.skip")}
          </Button>
          <Button onClick={onSync}>{t("zaloPersonal.syncOffer.sync")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
