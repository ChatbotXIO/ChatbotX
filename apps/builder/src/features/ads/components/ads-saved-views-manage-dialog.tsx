"use client"

import type {
  SavedView,
  SavedViewConfig,
} from "@chatbotx.io/business/ads-saved-view/schema"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import type { AdsSavedViews } from "../hooks/use-ads-saved-views"
import { AdsSavedViewDialog } from "./ads-saved-view-dialog"
import { AdsTrackingLinkDeleteDialog } from "./ads-tracking-link-delete-dialog"

/** Every view the member can see, with what they may do to it: rename, replace its settings with the tab's current ones, delete (confirmed). */
export function AdsSavedViewsManageDialog({
  currentView,
  canManage,
  onClose,
  savedViews,
}: {
  currentView: SavedViewConfig
  /** The member manages ads: they may share a view they rename. */
  canManage: boolean
  onClose: () => void
  savedViews: AdsSavedViews
}) {
  const t = useTranslations()
  const [toDelete, setToDelete] = useState<SavedView | null>(null)
  const [toEdit, setToEdit] = useState<SavedView | null>(null)
  const { views, total, query } = savedViews
  // Nothing left to manage (the last view was deleted): leave, never an empty list.
  useEffect(() => {
    if (query.isSuccess && views.length === 0) {
      onClose()
    }
  }, [query.isSuccess, views.length, onClose])
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("ads.campaigns.views.manage.title")}</DialogTitle>
          <DialogDescription>
            {t("ads.campaigns.views.manage.description")}
          </DialogDescription>
        </DialogHeader>
        <ul className="divide-y rounded-lg border">
          {views.map((view) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 p-3"
              data-testid="saved-view-row"
              key={view.id}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="truncate font-medium text-sm">
                  {view.name}
                </span>
                <Badge variant="secondary">
                  {t(
                    view.visibility === "shared"
                      ? "ads.campaigns.views.manage.sharedBadge"
                      : "ads.campaigns.views.manage.personalBadge",
                  )}
                </Badge>
              </div>
              {view.canEdit ? (
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    onClick={() => setToEdit(view)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {t("ads.campaigns.views.manage.rename")}
                  </Button>
                  <Button
                    disabled={savedViews.isSaving}
                    onClick={() =>
                      savedViews.save(
                        {
                          id: view.id,
                          config: currentView,
                          expectedUpdatedAt: view.updatedAt,
                        },
                        "ads.campaigns.views.updated",
                      )
                    }
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {t("ads.campaigns.views.manage.update")}
                  </Button>
                  <Button
                    onClick={() => setToDelete(view)}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {t("actions.delete")}
                  </Button>
                </div>
              ) : (
                <span className="text-muted-foreground text-xs">
                  {t("ads.campaigns.views.manage.readOnly")}
                </span>
              )}
            </li>
          ))}
        </ul>
        {query.isError ? (
          <div className="flex flex-wrap items-center gap-2" role="alert">
            <span className="text-sm">
              {t("ads.campaigns.views.loadError")}
            </span>
            <Button
              onClick={() =>
                query.isFetchNextPageError
                  ? query.fetchNextPage()
                  : query.refetch()
              }
              size="sm"
              type="button"
              variant="outline"
            >
              {t("ads.time.error.retry")}
            </Button>
          </div>
        ) : null}
        {query.hasNextPage && !query.isError ? (
          <Button
            disabled={query.isFetchingNextPage}
            onClick={() => query.fetchNextPage()}
            type="button"
            variant="outline"
          >
            {t("ads.campaigns.views.showMore", { shown: views.length, total })}
          </Button>
        ) : null}
        {toEdit ? (
          <AdsSavedViewDialog
            canManage={canManage}
            mode={{ kind: "edit", view: toEdit }}
            onClose={() => setToEdit(null)}
            savedViews={savedViews}
          />
        ) : null}
        {toDelete ? (
          <AdsTrackingLinkDeleteDialog
            body={t(
              toDelete.visibility === "shared"
                ? "ads.campaigns.views.delete.bodyShared"
                : "ads.campaigns.views.delete.bodyPersonal",
            )}
            isPending={savedViews.isDeleting}
            onConfirm={() =>
              savedViews.remove(toDelete.id, () => setToDelete(null))
            }
            onOpenChange={(open) => !open && setToDelete(null)}
            open
            title={t("ads.campaigns.views.delete.title", {
              name: toDelete.name,
            })}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
