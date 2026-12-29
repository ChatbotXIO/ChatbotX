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

type ReplaceEditedDialogProps = {
  /** Cards whose hand-edited values the change would replace. */
  editedCount: number
  open: boolean
  onCancel: () => void
  onConfirm: () => void
}

/** Asks before a set choice re-seeds cards whose values the user typed by hand. */
export function ReplaceEditedDialog({
  editedCount,
  open,
  onCancel,
  onConfirm,
}: ReplaceEditedDialogProps) {
  const t = useTranslations()
  return (
    <AlertDialog onOpenChange={(next) => !next && onCancel()} open={open}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t(
              "messenger.messageTemplate.contentSets.broadcast.replaceEdited.title",
              { count: editedCount },
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              "messenger.messageTemplate.contentSets.broadcast.replaceEdited.description",
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>
            {t(
              "messenger.messageTemplate.contentSets.broadcast.replaceEdited.confirm",
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
