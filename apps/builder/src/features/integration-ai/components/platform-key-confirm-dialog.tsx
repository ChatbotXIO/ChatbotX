"use client"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { useTranslations } from "next-intl"

type PlatformKeyConfirmDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
}

/**
 * Asked when a workspace turns on the platform's shared AI key: its AI traffic
 * then goes through a key the workspace does not own. Closing it any other way
 * leaves the workspace on its own key.
 */
export function PlatformKeyConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
}: PlatformKeyConfirmDialogProps) {
  const t = useTranslations("integrations.platformSource")
  return (
    <AlertDialog onOpenChange={onOpenChange} open={open}>
      {/* Opened from inside the Connect dialog: keep its backdrop so that dialog dims. */}
      <AlertDialogContent overlayProps={{ forceRender: true }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("confirmTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("confirmDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("confirmCancel")}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>
            {t("confirmAction")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
