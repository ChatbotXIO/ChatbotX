"use client"

import type {
  SavedView,
  SavedViewConfig,
} from "@chatbotx.io/business/ads-saved-view/schema"
import { ADS_SAVED_VIEW_NAME_MAX_LENGTH } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import type { AdsSavedViews } from "../hooks/use-ads-saved-views"

/** What the dialog does: save the tab's current state as a new view, or rename / move an existing one. */
export type SavedViewDialogMode =
  | { kind: "create"; config: SavedViewConfig }
  | { kind: "edit"; view: SavedView }

/**
 * Names a view (and, for a member who manages ads, shares it). Renaming sends
 * only the name and the scope, never the config, so a rename cannot undo
 * someone else's newer filters.
 */
export function AdsSavedViewDialog({
  canManage,
  mode,
  onClose,
  savedViews,
}: {
  /** The member manages ads: they may share a view, and move a shared one. */
  canManage: boolean
  mode: SavedViewDialogMode
  onClose: () => void
  savedViews: AdsSavedViews
}) {
  const t = useTranslations()
  const nameId = useId()
  const isEdit = mode.kind === "edit"
  // The revision to guard against is the list's current one, not the one this
  // dialog opened with: after a refused change the list is read again, and a
  // retry then replaces what the member has now been told about.
  const liveRevision =
    mode.kind === "edit"
      ? (savedViews.views.find((candidate) => candidate.id === mode.view.id)
          ?.updatedAt ?? mode.view.updatedAt)
      : undefined
  const [name, setName] = useState(isEdit ? mode.view.name : "")
  const [isShared, setShared] = useState(
    isEdit ? mode.view.visibility === "shared" : false,
  )
  const trimmed = name.trim()
  const submit = () => {
    if (mode.kind === "create") {
      savedViews.save(
        {
          name: trimmed,
          visibility: isShared ? "shared" : "personal",
          config: mode.config,
        },
        "ads.campaigns.views.saved",
        onClose,
      )
      return
    }
    const wasShared = mode.view.visibility === "shared"
    const movedTo: SavedView["visibility"] = isShared ? "shared" : "personal"
    savedViews.save(
      {
        id: mode.view.id,
        name: trimmed === mode.view.name ? undefined : trimmed,
        visibility: isShared === wasShared ? undefined : movedTo,
        expectedUpdatedAt: liveRevision,
      },
      "ads.campaigns.views.renamed",
      onClose,
    )
  }
  const unchanged =
    isEdit &&
    trimmed === mode.view.name &&
    isShared === (mode.view.visibility === "shared")
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t(
              isEdit
                ? "ads.campaigns.views.dialog.editTitle"
                : "ads.campaigns.views.dialog.saveTitle",
            )}
          </DialogTitle>
          <DialogDescription>
            {t("ads.campaigns.views.dialog.description")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={nameId}>{t("fields.name.label")}</Label>
            <Input
              autoComplete="off"
              autoFocus
              id={nameId}
              maxLength={ADS_SAVED_VIEW_NAME_MAX_LENGTH}
              onChange={(event) => setName(event.target.value)}
              value={name}
            />
          </div>
          {canManage ? (
            <div className="flex items-start gap-2">
              <Checkbox
                checked={isShared}
                id={`${nameId}-shared`}
                onCheckedChange={(checked) => setShared(checked === true)}
              />
              <div className="space-y-1">
                <Label htmlFor={`${nameId}-shared`}>
                  {t("ads.campaigns.views.dialog.shared")}
                </Label>
                <p className="text-muted-foreground text-xs">
                  {t("ads.campaigns.views.dialog.sharedHint")}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-muted-foreground text-xs">
              {t("ads.campaigns.views.dialog.personalHint")}
            </p>
          )}
          <DialogFooter>
            <Button onClick={onClose} type="button" variant="ghost">
              {t("actions.cancel")}
            </Button>
            <Button
              disabled={trimmed === "" || unchanged || savedViews.isSaving}
              type="submit"
            >
              {savedViews.isSaving ? (
                <Loader2Icon className="animate-spin" />
              ) : null}
              {t("actions.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
