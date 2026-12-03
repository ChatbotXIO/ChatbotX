"use client"

import { useTranslations } from "next-intl"
import { ConfirmDialog } from "@/components/confirm-dialog"

/** The item a trash button asked to remove: its id, and the name the dialog shows. */
export type RemovalTarget = {
  id: string
  name: string
}

type ConfirmRemoveDialogProps = {
  /** `null` keeps the dialog closed. */
  target: RemovalTarget | null
  onClose: () => void
  onConfirm: (id: string) => void
}

/**
 * Every remove button in the Meta Business Agent screens asks first: the item
 * is gone from Meta at once and cannot be brought back.
 */
export function ConfirmRemoveDialog({
  target,
  onClose,
  onConfirm,
}: ConfirmRemoveDialogProps) {
  const t = useTranslations()
  return (
    <ConfirmDialog
      confirmLabel={t("metaBusinessAgent.confirmRemove.confirm")}
      description={t("metaBusinessAgent.confirmRemove.description")}
      destructive
      onConfirm={() => {
        if (target) {
          onConfirm(target.id)
        }
        onClose()
      }}
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
      open={target !== null}
      title={t("metaBusinessAgent.confirmRemove.title", {
        name: target?.name ?? "",
      })}
    />
  )
}
