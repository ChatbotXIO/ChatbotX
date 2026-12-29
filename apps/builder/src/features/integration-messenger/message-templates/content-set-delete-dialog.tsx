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
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  RadioGroup,
  RadioGroupItem,
} from "@chatbotx.io/ui/components/ui/radio-group"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useId, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { deleteMessengerTemplateContentSetAction } from "./actions/content-sets"
import { type ContentSetCopy, setNamed } from "./lib/content-sets"

type DeleteScope = "one" | "all"

const deleteScopes: DeleteScope[] = ["one", "all"]

type ContentSetDeleteDialogProps = {
  open: boolean
  workspaceId: string
  anchorId: string
  setName: string
  /** The compatible copies; the ones that have the set are the "all" scope. */
  copies: ContentSetCopy[]
  onClose: () => void
  onDeleted: () => void
}

/** Confirms deleting a set on this Page or on every Page that has it; a refused delete (the default set) shows the server's reason. */
export function ContentSetDeleteDialog({
  open,
  workspaceId,
  anchorId,
  setName,
  copies,
  onClose,
  onDeleted,
}: ContentSetDeleteDialogProps) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const scopeId = useId()
  const holders = copies.filter((copy) => setNamed(copy, setName))
  const anchor = copies.find((copy) => copy.templateId === anchorId)
  // A set this Page does not have cannot be deleted "on this Page".
  const anchorHasSet = Boolean(anchor && setNamed(anchor, setName))
  const [scope, setScope] = useState<DeleteScope>(anchorHasSet ? "one" : "all")
  const [error, setError] = useState<string | null>(null)

  const { execute, isPending } = useAction(
    deleteMessengerTemplateContentSetAction.bind(null, workspaceId, anchorId),
    {
      async onSuccess() {
        toast.success(t("messenger.messageTemplate.contentSets.deleted"))
        await queryClient.invalidateQueries({
          queryKey: orpc.messengerMessageTemplateAPIs.key(),
        })
        onDeleted()
      },
      onError({ error: actionError }) {
        setError(
          actionError.serverError ??
            t("messenger.messageTemplate.contentSets.deleteFailed"),
        )
      },
    },
  )

  const confirm = () => {
    setError(null)
    execute({
      name: setName,
      targets: (scope === "all"
        ? holders.map((copy) => copy.templateId)
        : [anchorId]
      ).map((templateId) => ({ templateId })),
    })
  }

  return (
    <AlertDialog
      onOpenChange={(next) => {
        if (!next) {
          setError(null)
          onClose()
        }
      }}
      open={open}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("messenger.messageTemplate.contentSets.delete.title", {
              name: setName,
            })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("messenger.messageTemplate.contentSets.delete.description")}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <RadioGroup
          aria-label={t("messenger.messageTemplate.contentSets.delete.scope")}
          onValueChange={(value) => setScope(value as DeleteScope)}
          value={scope}
        >
          {deleteScopes.map((option) => (
            <Label
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-lg border p-3 font-normal",
                scope === option && "border-primary bg-primary/5",
                option === "one" &&
                  !anchorHasSet &&
                  "cursor-not-allowed opacity-60",
              )}
              htmlFor={`${scopeId}-${option}`}
              key={option}
            >
              <RadioGroupItem
                className="mt-1"
                disabled={option === "one" && !anchorHasSet}
                id={`${scopeId}-${option}`}
                value={option}
              />
              <span>
                <span className="block font-medium text-sm">
                  {option === "one"
                    ? t("messenger.messageTemplate.contentSets.scope.one")
                    : t("messenger.messageTemplate.contentSets.delete.all", {
                        count: holders.length,
                      })}
                </span>
                {option === "one" && (
                  <span className="block text-muted-foreground text-xs">
                    {anchorHasSet
                      ? anchor?.pageName
                      : t(
                          "messenger.messageTemplate.contentSets.delete.notHere",
                          {
                            page: anchor?.pageName ?? "",
                          },
                        )}
                  </span>
                )}
              </span>
            </Label>
          ))}
        </RadioGroup>

        <p className="text-muted-foreground text-xs">
          {t("messenger.messageTemplate.contentSets.delete.irreversible")}
        </p>
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        )}

        <AlertDialogFooter>
          <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
          <Button disabled={isPending} onClick={confirm} variant="destructive">
            {scope === "all"
              ? t("messenger.messageTemplate.contentSets.delete.confirmAll", {
                  count: holders.length,
                })
              : t("messenger.messageTemplate.contentSets.delete.confirmOne")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
