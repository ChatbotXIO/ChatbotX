"use client"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"

/**
 * Asked when a save was refused because the post changed elsewhere (another
 * tab, a teammate, the assistant): one of the two versions is lost, so the
 * person picks which.
 */
export const ChangedElsewhereDialog = ({
  onDismiss,
  onLoadNewer,
  onOverwrite,
  open,
}: {
  onDismiss: () => void
  onLoadNewer: () => void
  onOverwrite: () => void
  open: boolean
}) => {
  const t = useTranslations("composer.changedElsewhere")
  return (
    <AlertDialog
      onOpenChange={(next) => {
        if (!next) {
          onDismiss()
        }
      }}
      open={open}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("description")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
          <Button onClick={onOverwrite} type="button" variant="outline">
            {t("keepMine")}
          </Button>
          <Button onClick={onLoadNewer} type="button">
            {t("loadNewer")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
