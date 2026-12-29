"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"
import { Loader2Icon, PlusIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { orpc } from "@/lib/orpc/query"
import { relativeToNow } from "../lib/relative-to-now"
import {
  useInvalidateConnectLinks,
  useReportConnectLinkError,
} from "../lib/use-connect-link-feedback"
import { useConnectLinkProviderLabel } from "../lib/use-provider-label"
import type { ConnectLinkBundleResource } from "../schema/bundle-resource"
import {
  CopyLinkButton,
  NewLinkButton,
  TurnOffLinkButton,
} from "./connect-link-actions"

const PAGE_SIZE = 10
const SKELETON_KEYS = ["first", "second", "third"] as const
const MAX_NAMED_CHANNELS = 3

const STATUS_KEYS = {
  active: "statusActive",
  expired: "statusExpired",
  turned_off: "statusTurnedOff",
} as const satisfies Record<ConnectLinkBundleResource["status"], string>

type ConnectLinkListProps = {
  workspaceId: string
  onOpenLink: (id: string) => void
}

/** Creates a link with every channel ticked and opens it, so the first thing a person sees is the URL to send. */
function CreateLinkButton({ workspaceId, onOpenLink }: ConnectLinkListProps) {
  const t = useTranslations("connectLinkDialog")
  const format = useFormatter()
  const queryClient = useQueryClient()
  const invalidate = useInvalidateConnectLinks()
  const reportError = useReportConnectLinkError()
  const create = useMutation(
    orpc.connectLinkBundlesAPI.create.mutationOptions({
      onSuccess: async (created) => {
        // The URL comes back once with the new link: seed the open view with it.
        queryClient.setQueryData(
          orpc.connectLinkBundlesAPI.get.queryKey({
            input: { workspaceId, id: created.id },
          }),
          created,
        )
        await invalidate()
        onOpenLink(created.id)
      },
      onError: reportError,
    }),
  )
  return (
    <Button
      disabled={create.isPending}
      onClick={() =>
        create.mutate({
          workspaceId,
          // Named in the person's language and to the minute, so two links made the same day differ.
          name: t("defaultName", {
            date: format.dateTime(new Date(), {
              dateStyle: "medium",
              timeStyle: "short",
            }),
          }),
        })
      }
      type="button"
    >
      {create.isPending ? (
        <Loader2Icon aria-hidden className="animate-spin" />
      ) : (
        <PlusIcon aria-hidden />
      )}
      {t("createLink")}
    </Button>
  )
}

function ConnectLinkRow({
  workspaceId,
  link,
  onOpenLink,
}: {
  workspaceId: string
  link: ConnectLinkBundleResource
  onOpenLink: (id: string) => void
}) {
  const t = useTranslations("connectLinkDialog")
  const tCommon = useTranslations()
  const format = useFormatter()
  const providerLabel = useConnectLinkProviderLabel()
  const isActive = link.status === "active"
  const named = link.providers.slice(0, MAX_NAMED_CHANNELS).map(providerLabel)
  const hiddenCount = link.providers.length - named.length
  const channels = `${named.join(", ")}${hiddenCount > 0 ? ` +${hiddenCount}` : ""}`

  return (
    <li className="flex flex-col gap-2 rounded-lg border bg-card p-3 text-start">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 break-words font-medium">{link.name}</p>
        <Badge variant={isActive ? "default" : "secondary"}>
          {t(STATUS_KEYS[link.status])}
        </Badge>
      </div>
      <p className="break-words text-muted-foreground text-sm">{channels}</p>
      <p className="text-muted-foreground text-sm">
        {t("lastOpened")}{" "}
        <span className="text-foreground">
          {link.lastOpenedAt
            ? relativeToNow(format, link.lastOpenedAt)
            : t("never")}
        </span>
        {" · "}
        {t("accountsConnected", { count: link.connectedAccountCount })}
      </p>
      {isActive ? (
        <div className="flex flex-wrap items-center gap-2">
          <CopyLinkButton link={link} nameInLabel workspaceId={workspaceId} />
          <Button
            aria-label={t("actionFor", {
              action: tCommon("actions.edit"),
              name: link.name,
            })}
            onClick={() => onOpenLink(link.id)}
            size="sm"
            type="button"
            variant="outline"
          >
            {tCommon("actions.edit")}
          </Button>
          <NewLinkButton link={link} nameInLabel workspaceId={workspaceId} />
          <TurnOffLinkButton
            link={link}
            nameInLabel
            workspaceId={workspaceId}
          />
        </div>
      ) : null}
    </li>
  )
}

export function ConnectLinkList({
  workspaceId,
  onOpenLink,
}: ConnectLinkListProps) {
  const t = useTranslations("connectLinkDialog")
  const tCommon = useTranslations()
  const links = useInfiniteQuery(
    orpc.connectLinkBundlesAPI.list.infiniteOptions({
      input: (cursor: string | undefined) => ({
        workspaceId,
        limit: PAGE_SIZE,
        cursor,
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
  )

  if (links.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-2">
        {SKELETON_KEYS.map((key) => (
          <Skeleton className="h-24 w-full rounded-lg" key={key} />
        ))}
      </div>
    )
  }

  if (links.isError && !links.data) {
    return (
      <div className="flex flex-col items-start gap-3" role="alert">
        <p className="text-sm">{t("listError")}</p>
        <Button
          onClick={() => links.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          {tCommon("actions.retry")}
        </Button>
      </div>
    )
  }

  const rows = links.data.pages.flatMap((page) => page.data)

  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-muted-foreground text-sm">{t("emptyDescription")}</p>
        <CreateLinkButton onOpenLink={onOpenLink} workspaceId={workspaceId} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end">
        <CreateLinkButton onOpenLink={onOpenLink} workspaceId={workspaceId} />
      </div>
      <ul className="flex flex-col gap-2">
        {rows.map((link) => (
          <ConnectLinkRow
            key={link.id}
            link={link}
            onOpenLink={onOpenLink}
            workspaceId={workspaceId}
          />
        ))}
      </ul>
      {links.isFetchNextPageError ? (
        <p className="text-center text-destructive text-sm" role="alert">
          {t("loadMoreFailed")}
        </p>
      ) : null}
      {links.hasNextPage ? (
        <Button
          className="self-center"
          disabled={links.isFetchingNextPage}
          onClick={() => links.fetchNextPage()}
          type="button"
          variant="outline"
        >
          {links.isFetchingNextPage ? (
            <Loader2Icon aria-hidden className="animate-spin" />
          ) : null}
          {tCommon("actions.loadMore")}
        </Button>
      ) : null}
    </div>
  )
}
