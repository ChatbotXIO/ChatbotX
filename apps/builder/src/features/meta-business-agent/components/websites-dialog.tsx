"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery } from "@tanstack/react-query"
import { PencilIcon, XIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import type { z } from "zod"
import { orpc } from "@/lib/orpc/query"
import { useInvalidateMetaBusinessAgent } from "../hooks/use-invalidate-meta-business-agent"
import { useMetaBusinessAgentErrorMessage } from "../lib/error-message"
import { POLL_BOUNDS, useBoundedRefetchInterval } from "../lib/polling"
import {
  EMPTY_WEBSITE_DRAFT,
  type WebsiteDraft,
  type WebsiteFormErrorKey,
  type WebsiteRow,
  websiteDraftFromRow,
  websiteFieldsFromDraft,
  websiteFieldsFromRow,
} from "../lib/website-form"
import { isWebsiteBusy, WEBSITE_STATUS_DISPLAY } from "../lib/website-status"
import type { listWebsitesResponse } from "../schema/knowledge-sources"
import {
  ConfirmRemoveDialog,
  type RemovalTarget,
} from "./confirm-remove-dialog"
import { OptionalBadge } from "./optional-badge"
import { TestDisclosure } from "./test-disclosure"
import { WebsiteForm } from "./website-form"

type WebsitesDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  workspaceId: string
  inboxId: string
  canManage: boolean
}

type WebsiteList = z.infer<typeof listWebsitesResponse>

const FORM_ERROR_KEYS = {
  addressInvalid: "metaBusinessAgent.websites.errors.addressInvalid",
  addressNotHttps: "metaBusinessAgent.websites.errors.addressNotHttps",
  addressCredentials: "metaBusinessAgent.websites.errors.addressCredentials",
  pagesRequired: "metaBusinessAgent.websites.errors.pagesRequired",
} as const satisfies Record<WebsiteFormErrorKey, string>

const hasBusyWebsite = (data: WebsiteList | undefined): boolean =>
  data?.websites.some((website) => isWebsiteBusy(website.status)) ?? false

type WebsiteRowItemProps = {
  website: WebsiteRow
  canManage: boolean
  isBusy: boolean
  onEdit: () => void
  onRetry: () => void
  onRemove: () => void
}

function WebsiteRowItem({
  website,
  canManage,
  isBusy,
  onEdit,
  onRetry,
  onRemove,
}: WebsiteRowItemProps) {
  const t = useTranslations()
  const format = useFormatter()
  const display = WEBSITE_STATUS_DISPLAY[website.status]
  const [isTechnicalOpen, setIsTechnicalOpen] = useState(false)
  const readAgo =
    website.status === "ready" && website.lastCrawledAt
      ? ` · ${t("metaBusinessAgent.websites.readAgo", { time: format.relativeTime(website.lastCrawledAt) })}`
      : ""

  return (
    <li className="flex items-center gap-2 rounded-md border px-2 py-1.5">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-sm">{website.url}</p>
        <p className={`text-xs ${display.toneClass}`}>
          {t(display.labelKey, { count: website.pagesCrawled ?? 0 })}
          {readAgo}
        </p>
        {website.status === "failed" && website.crawlError ? (
          <TestDisclosure
            isOpen={isTechnicalOpen}
            onToggle={() => setIsTechnicalOpen((open) => !open)}
            title={t("metaBusinessAgent.websites.technicalDetails")}
          >
            <p className="break-words text-muted-foreground text-xs">
              {website.crawlError}
            </p>
          </TestDisclosure>
        ) : null}
      </div>
      {canManage ? (
        <>
          {website.status === "failed" ? (
            <Button
              disabled={isBusy}
              onClick={onRetry}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("actions.retry")}
            </Button>
          ) : null}
          <Button
            aria-label={t("metaBusinessAgent.websites.editWebsite")}
            disabled={isBusy}
            onClick={onEdit}
            size="icon"
            type="button"
            variant="ghost"
          >
            <PencilIcon />
          </Button>
          <Button
            aria-label={t("metaBusinessAgent.websites.removeWebsite")}
            disabled={isBusy}
            onClick={onRemove}
            size="icon"
            type="button"
            variant="ghost"
          >
            <XIcon />
          </Button>
        </>
      ) : null}
    </li>
  )
}

/** The websites Meta AI reads: add, edit, retry and remove; reading takes minutes, so the list is polled for a while. */
export function WebsitesDialog({
  open,
  onOpenChange,
  workspaceId,
  inboxId,
  canManage,
}: WebsitesDialogProps) {
  const t = useTranslations()
  const errorMessage = useMetaBusinessAgentErrorMessage()
  const invalidate = useInvalidateMetaBusinessAgent()
  const [draft, setDraft] = useState<WebsiteDraft | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [removing, setRemoving] = useState<RemovalTarget | null>(null)
  const polling = useBoundedRefetchInterval<WebsiteList>(
    POLL_BOUNDS.websiteCrawl,
    hasBusyWebsite,
  )
  const websites = useQuery(
    orpc.metaBusinessAgentAPIs.listWebsites.queryOptions({
      enabled: open,
      input: { workspaceId, inboxId },
      refetchInterval: polling.refetchInterval,
    }),
  )

  const closeForm = () => {
    setDraft(null)
    setFormError(null)
  }
  const saved = async () => {
    // Saving restarts the crawl: poll again for a fresh bounded window.
    polling.restart()
    await invalidate("websites")
    closeForm()
    toast.success(t("messages.savedSuccessfully"))
  }
  // A failed write may still have changed Meta, so the list is refreshed too.
  const failedInForm = async (failure: Error) => {
    setFormError(errorMessage(failure))
    await invalidate("websites")
  }
  const failedWithToast = async (failure: Error) => {
    toast.error(errorMessage(failure))
    await invalidate("websites")
  }
  const add = useMutation(
    orpc.metaBusinessAgentAPIs.addWebsite.mutationOptions(),
  )
  const update = useMutation(
    orpc.metaBusinessAgentAPIs.updateWebsite.mutationOptions(),
  )
  const remove = useMutation(
    orpc.metaBusinessAgentAPIs.removeWebsite.mutationOptions(),
  )
  // The form reports under itself; a row's own Retry and remove use a toast.
  const formCallbacks = { onSuccess: saved, onError: failedInForm }
  const rowCallbacks = {
    onSuccess: () => {
      polling.restart()
      return invalidate("websites")
    },
    onError: failedWithToast,
  }
  const isBusy = add.isPending || update.isPending || remove.isPending

  const list = websites.data?.websites
  // An empty list shows the add form on its own, without filler text.
  const activeDraft =
    draft ?? (canManage && list?.length === 0 ? EMPTY_WEBSITE_DRAFT : null)
  const isPolling = list?.some((website) => isWebsiteBusy(website.status))
  const showCheckAgain = Boolean(isPolling) && polling.isExhausted()

  const ids = { workspaceId, inboxId }
  const submit = (current: WebsiteDraft) => {
    const result = websiteFieldsFromDraft(current)
    if (!result.ok) {
      setFormError(t(FORM_ERROR_KEYS[result.error]))
      return
    }
    setFormError(null)
    if (current.id) {
      update.mutate(
        { ...ids, websiteId: current.id, ...result.fields },
        formCallbacks,
      )
    } else {
      add.mutate({ ...ids, ...result.fields }, formCallbacks)
    }
  }
  const handleOpenChange = (next: boolean) => {
    if (!next) {
      closeForm()
    }
    onOpenChange(next)
  }

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader className="flex-row items-start justify-between gap-4 pr-8">
          <div className="flex flex-col gap-1">
            <DialogTitle className="flex items-center gap-2">
              {t("metaBusinessAgent.websites.title")}
              <OptionalBadge />
            </DialogTitle>
            <DialogDescription>
              {t("metaBusinessAgent.websites.description")}
            </DialogDescription>
          </div>
          {canManage && list?.length ? (
            <Button
              disabled={isBusy || draft !== null}
              onClick={() => setDraft(EMPTY_WEBSITE_DRAFT)}
              size="sm"
              type="button"
            >
              {t("metaBusinessAgent.websites.add")}
            </Button>
          ) : null}
        </DialogHeader>
        {websites.isPending ? <Skeleton className="h-16 w-full" /> : null}
        {websites.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(websites.error)}
          </p>
        ) : null}
        {activeDraft ? (
          <WebsiteForm
            canCancel={draft !== null}
            draft={activeDraft}
            error={formError}
            isBusy={isBusy}
            onCancel={closeForm}
            onChange={(patch) => setDraft({ ...activeDraft, ...patch })}
            onSubmit={() => submit(activeDraft)}
          />
        ) : null}
        <ul className="space-y-1">
          {list?.map((website) => (
            <WebsiteRowItem
              canManage={canManage}
              isBusy={isBusy}
              key={website.id}
              onEdit={() => {
                setFormError(null)
                setDraft(websiteDraftFromRow(website))
              }}
              onRemove={() =>
                setRemoving({ id: website.id, name: website.url })
              }
              onRetry={() =>
                update.mutate(
                  {
                    ...ids,
                    websiteId: website.id,
                    ...websiteFieldsFromRow(website),
                  },
                  rowCallbacks,
                )
              }
              website={website}
            />
          ))}
        </ul>
        {showCheckAgain ? (
          <Button
            onClick={() => {
              polling.restart()
              websites.refetch()
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("metaBusinessAgent.checkAgain")}
          </Button>
        ) : null}
        {canManage ? null : (
          <p className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.adminOnly")}
          </p>
        )}
        <ConfirmRemoveDialog
          onClose={() => setRemoving(null)}
          onConfirm={(websiteId) =>
            remove.mutate({ ...ids, websiteId }, rowCallbacks)
          }
          target={removing}
        />
        <DialogFooter>
          <Button
            onClick={() => handleOpenChange(false)}
            type="button"
            variant="outline"
          >
            {t("metaBusinessAgent.done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
