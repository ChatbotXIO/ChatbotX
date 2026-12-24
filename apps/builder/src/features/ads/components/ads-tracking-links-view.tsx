"use client"

import type { TrackingLink } from "@chatbotx.io/business/ads-tracking-link/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { EllipsisIcon, Loader2Icon, PlusIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { useClipboard } from "@/hooks/use-clipboard"
import { orpc } from "@/lib/orpc/query"
import { NETWORK_LABELS } from "../lib/ads-time-report"
import { trackingLinkErrorKey } from "../lib/tracking-link-errors"
import {
  type AdsTrackingLinkInboxOption,
  CHANNEL_LABEL_KEY,
} from "../lib/tracking-link-options"
import { AdsPageHeader } from "./ads-page-header"
import { AdsTrackingLinkCostDialog } from "./ads-tracking-link-cost-dialog"
import { AdsTrackingLinkCostsDialog } from "./ads-tracking-link-costs-dialog"
import { AdsTrackingLinkCreateDialog } from "./ads-tracking-link-create-dialog"
import { AdsTrackingLinkDeleteDialog } from "./ads-tracking-link-delete-dialog"
import { AdsTrackingLinkEditDialog } from "./ads-tracking-link-edit-dialog"

const SKELETON_KEYS = ["a", "b", "c"] as const

const isTrackingChannel = (
  channel: string,
): channel is keyof typeof CHANNEL_LABEL_KEY =>
  Object.hasOwn(CHANNEL_LABEL_KEY, channel)

function LinkRow({
  canManage,
  link,
  onCosts,
  onDelete,
  onEdit,
  onEnterCost,
  workspaceId,
}: {
  canManage: boolean
  link: TrackingLink
  onCosts: () => void
  onDelete: () => void
  onEdit: () => void
  onEnterCost: () => void
  workspaceId: string
}) {
  const t = useTranslations()
  const { handleCopy } = useClipboard()
  return (
    <TableRow>
      <TableCell className="whitespace-normal">
        <p className="break-words font-medium">{link.name}</p>
        {link.campaignName ? (
          <p className="break-words text-muted-foreground text-xs">
            {link.campaignName}
          </p>
        ) : null}
      </TableCell>
      <TableCell>{NETWORK_LABELS[link.network]}</TableCell>
      <TableCell className="whitespace-normal">
        <p className="break-words">{link.inboxName}</p>
        <p className="text-muted-foreground text-xs">
          {isTrackingChannel(link.channel)
            ? t(CHANNEL_LABEL_KEY[link.channel])
            : link.channel}
        </p>
        {link.url ? null : (
          <p className="text-destructive text-xs">
            {t("ads.trackingLinks.linkUnavailable")}
          </p>
        )}
      </TableCell>
      <TableCell className="w-10 text-right">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={t("ads.trackingLinks.actions.menuAria", {
                  name: link.name,
                })}
                size="icon"
                type="button"
                variant="ghost"
              />
            }
          >
            <EllipsisIcon aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {link.url ? (
              <DropdownMenuItem
                onClick={() => link.url && handleCopy(link.url)}
              >
                {t("ads.trackingLinks.actions.copy")}
              </DropdownMenuItem>
            ) : null}
            {canManage ? (
              <>
                <DropdownMenuItem onClick={onEdit}>
                  {t("actions.edit")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onEnterCost}>
                  {t("ads.trackingLinks.actions.enterCost")}
                </DropdownMenuItem>
              </>
            ) : null}
            <DropdownMenuItem onClick={onCosts}>
              {t("ads.trackingLinks.actions.costs")}
            </DropdownMenuItem>
            <DropdownMenuItem
              render={
                <Link
                  href={`/space/${workspaceId}/ads/ad-performance?network=${link.network}`}
                />
              }
            >
              {t("ads.trackingLinks.actions.viewReport")}
            </DropdownMenuItem>
            {canManage ? (
              <DropdownMenuItem onClick={onDelete} variant="destructive">
                {t("actions.delete")}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  )
}

/** The workspace's tracking links; members with `ads` also create, enter costs and delete. */
export function AdsTrackingLinksView({
  canManage,
  inboxOptions,
  workspaceId,
}: {
  canManage: boolean
  inboxOptions: readonly AdsTrackingLinkInboxOption[]
  workspaceId: string
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const [createOpen, setCreateOpen] = useState(false)
  const [costFor, setCostFor] = useState<TrackingLink | null>(null)
  const [costsFor, setCostsFor] = useState<TrackingLink | null>(null)
  const [deleting, setDeleting] = useState<TrackingLink | null>(null)
  const [editing, setEditing] = useState<TrackingLink | null>(null)
  const links = useQuery(
    orpc.adsAPI.listTrackingLinks.queryOptions({ input: { workspaceId } }),
  )
  const remove = useMutation(
    orpc.adsAPI.deleteTrackingLink.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
        toast.success(t("ads.trackingLinks.deleted"))
        setDeleting(null)
      },
      onError: (error) => toast.error(t(trackingLinkErrorKey(error))),
    }),
  )
  return (
    <>
      <AdsPageHeader
        actions={
          canManage ? (
            <Button onClick={() => setCreateOpen(true)} size="sm" type="button">
              <PlusIcon className="size-4" />
              {t("ads.trackingLinks.create")}
            </Button>
          ) : null
        }
        title={t("ads.nav.trackingLinks")}
      />
      <div className="flex flex-col gap-1 text-muted-foreground text-sm">
        <p>{t("ads.trackingLinks.note")}</p>
        <p>{t("ads.trackingLinks.docsNote")}</p>
      </div>
      {links.isPending ? (
        <div aria-busy="true" className="flex flex-col gap-2">
          {SKELETON_KEYS.map((key) => (
            <Skeleton className="h-12" key={key} />
          ))}
        </div>
      ) : null}
      {links.isError ? (
        <div className="flex items-center gap-3">
          <p className="text-destructive text-sm" role="alert">
            {t("messages.errorLoadingData")}
          </p>
          <Button
            disabled={links.isFetching}
            onClick={() => links.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {links.isFetching ? <Loader2Icon className="animate-spin" /> : null}
            {t("actions.retry")}
          </Button>
        </div>
      ) : null}
      {links.data?.data.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t("ads.trackingLinks.empty")}
        </p>
      ) : null}
      {links.data && links.data.data.length > 0 ? (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("ads.trackingLinks.columns.ad")}</TableHead>
                <TableHead>{t("ads.trackingLinks.columns.network")}</TableHead>
                <TableHead>{t("ads.trackingLinks.columns.inbox")}</TableHead>
                <TableHead>
                  <span className="sr-only">
                    {t("ads.trackingLinks.columns.actions")}
                  </span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {links.data.data.map((link) => (
                <LinkRow
                  canManage={canManage}
                  key={link.id}
                  link={link}
                  onCosts={() => setCostsFor(link)}
                  onDelete={() => setDeleting(link)}
                  onEdit={() => setEditing(link)}
                  onEnterCost={() => setCostFor(link)}
                  workspaceId={workspaceId}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      {canManage ? (
        <AdsTrackingLinkCreateDialog
          inboxOptions={inboxOptions}
          onOpenChange={setCreateOpen}
          open={createOpen}
          workspaceId={workspaceId}
        />
      ) : null}
      {editing ? (
        <AdsTrackingLinkEditDialog
          link={editing}
          onOpenChange={(open) => (open ? undefined : setEditing(null))}
          workspaceId={workspaceId}
        />
      ) : null}
      {costFor ? (
        <AdsTrackingLinkCostDialog
          link={costFor}
          onOpenChange={(open) => (open ? undefined : setCostFor(null))}
          workspaceId={workspaceId}
        />
      ) : null}
      {costsFor ? (
        <AdsTrackingLinkCostsDialog
          canManage={canManage}
          link={costsFor}
          onOpenChange={(open) => (open ? undefined : setCostsFor(null))}
          workspaceId={workspaceId}
        />
      ) : null}
      <AdsTrackingLinkDeleteDialog
        body={t("ads.trackingLinks.deleteBody")}
        isPending={remove.isPending}
        onConfirm={() =>
          deleting ? remove.mutate({ workspaceId, id: deleting.id }) : undefined
        }
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        open={deleting !== null}
        title={t("ads.trackingLinks.deleteTitle")}
      />
    </>
  )
}
