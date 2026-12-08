"use client"

import type { ImportStatus } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon, SquareIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { useWorkspaceId } from "@/hooks/routing"
import { cancelConversionImportAction } from "../actions/import"
import { useInvalidateImports } from "../hooks/use-conversions"
import { disabledReasonFor } from "../lib/access"
import { isImportActive } from "../lib/import-progress"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"

type ImportStopButtonProps = {
  importId: string
  status: ImportStatus
  /** A stop was already asked for. */
  cancelRequested: boolean
  /** A preview: it sends nothing, so stopping it loses nothing. */
  dryRun: boolean
}

/**
 * Stops an import. One that has not started loses nothing, so it stops at once;
 * a running one asks first, because the rows it already sent stay sent. Allowed
 * on an expired trial: stopping is cleanup.
 */
export function ImportStopButton({
  importId,
  status,
  cancelRequested,
  dryRun,
}: ImportStopButtonProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const invalidate = useInvalidateImports()
  const reason = disabledReasonFor(access, "remove")
  const [confirming, setConfirming] = useState(false)
  const stop = useAction(cancelConversionImportAction.bind(null, workspaceId), {
    onSuccess: () => {
      setConfirming(false)
      toast.success(
        t(
          dryRun
            ? "conversions.imports.stop.previewDone"
            : "conversions.imports.stop.done",
        ),
      )
    },
    onError: () => {
      setConfirming(false)
      toast.error(t("conversions.error.actionFailed"))
    },
    onSettled: () => {
      invalidate()
    },
  })
  if (!isImportActive(status)) {
    return null
  }
  // A waiting import and a preview lose nothing, so they stop at once; only a running real import asks first.
  const isWaiting = status === "pending" || dryRun
  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        disabled={reason !== null || cancelRequested || stop.isPending}
        onClick={() =>
          isWaiting ? stop.execute({ id: importId }) : setConfirming(true)
        }
        size="sm"
        type="button"
        variant="outline"
      >
        {stop.isPending ? (
          <Loader2Icon className="animate-spin" />
        ) : (
          <SquareIcon aria-hidden="true" />
        )}
        {t(
          cancelRequested
            ? "conversions.imports.stop.stopping"
            : "actions.stop",
        )}
      </Button>
      <DisabledReasonHint reason={reason} />
      <ConfirmDialog
        confirmLabel={t("conversions.imports.stop.confirm")}
        description={t("conversions.imports.stop.warning")}
        destructive
        isPending={stop.isPending}
        onConfirm={() => stop.execute({ id: importId })}
        onOpenChange={setConfirming}
        open={confirming}
        title={t("conversions.imports.stop.title")}
      />
    </div>
  )
}
