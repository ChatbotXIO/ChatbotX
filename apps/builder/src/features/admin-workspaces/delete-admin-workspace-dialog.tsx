"use client"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@chatbotx.io/ui/components/ui/alert-dialog"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Loader2Icon, Trash2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { type FormEvent, useId, useState } from "react"
import { toastActionError } from "@/lib/errors/safe-action-error-handler"
import { scheduleAdminWorkspaceDeletionAction } from "./actions/workspace-deletion.action"

export function DeleteAdminWorkspaceDialog({
  workspace,
}: {
  workspace: { id: string; name: string }
}) {
  const t = useTranslations()
  const router = useRouter()
  const inputId = useId()
  const [open, setOpen] = useState(false)
  const [typedName, setTypedName] = useState("")

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen)
    setTypedName("")
  }

  const { execute, isPending } = useAction(
    scheduleAdminWorkspaceDeletionAction.bind(null, workspace.id),
    {
      onSuccess: () => {
        handleOpenChange(false)
        router.refresh()
      },
      onError: (result) => {
        toastActionError(t("platformAdmin.workspaces.deletionRequestFailed"))(
          result,
        )
        router.refresh()
      },
    },
  )

  const canDelete = typedName === workspace.name && !isPending

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (canDelete) {
      execute()
    }
  }

  return (
    <AlertDialog onOpenChange={handleOpenChange} open={open}>
      <AlertDialogTrigger
        render={
          <Button size="sm" type="button" variant="destructive">
            <Trash2Icon aria-hidden="true" className="size-4" />
            {t("actions.delete")}
          </Button>
        }
      />
      <AlertDialogContent>
        <form className="grid gap-4" onSubmit={handleSubmit}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("workspace.deletion.confirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("platformAdmin.workspaces.deleteDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2">
            <Label className="block leading-normal" htmlFor={inputId}>
              {t.rich("platformAdmin.workspaces.deleteConfirmHint", {
                name: workspace.name,
                code: (chunks) => (
                  <code className="whitespace-pre-wrap break-words rounded bg-muted px-1 py-0.5 font-mono">
                    {chunks}
                  </code>
                ),
              })}
            </Label>
            <Input
              autoComplete="off"
              disabled={isPending}
              id={inputId}
              onChange={(event) => setTypedName(event.target.value)}
              value={typedName}
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isPending} type="button">
              {t("actions.cancel")}
            </AlertDialogCancel>
            <Button disabled={!canDelete} type="submit" variant="destructive">
              {isPending && <Loader2Icon className="animate-spin" />}
              {t("workspace.deletion.schedule")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}
