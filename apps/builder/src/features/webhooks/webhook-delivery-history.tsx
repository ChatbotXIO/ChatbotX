"use client"

import {
  LIVE_WEBHOOK_DELIVERY_STATUSES,
  type WebhookDeliveryEventType,
  type WebhookDeliveryStatus,
  webhookDeliveryEventTypes,
  webhookDeliveryStatuses,
} from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { ChevronDownIcon, Loader2Icon, SendIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { FilterSelect } from "@/components/filter-select"
import { orpc } from "@/lib/orpc/query"
import { resendWebhookDeliveryAction } from "./actions/resend-webhook-delivery-action"
import type { PublicWebhookDelivery } from "./schema/delivery"

const ALL = "all"
const SKELETON_ROW_KEYS = ["a", "b", "c", "d"] as const
const PAGE_SIZE = 25

const eventLabelKeys = {
  message_received: "webhooks.messages.events.received",
  message_sent: "webhooks.messages.events.sent",
  message_read: "webhooks.messages.events.read",
  message_failed: "webhooks.messages.events.failed",
  attention_opened: "webhooks.adsAttention.history.opened",
  attention_resolved: "webhooks.adsAttention.history.resolved",
  attention_summary: "webhooks.adsAttention.history.summary",
} as const satisfies Record<WebhookDeliveryEventType, string>

const statusLabelKeys = {
  pending: "webhooks.history.status.pending",
  processing: "webhooks.history.status.processing",
  succeeded: "webhooks.history.status.succeeded",
  failed: "webhooks.history.status.failed",
  skipped: "webhooks.history.status.skipped",
} as const satisfies Record<WebhookDeliveryStatus, string>

const statusBadgeVariants = {
  pending: "secondary",
  processing: "secondary",
  succeeded: "default",
  failed: "destructive",
  skipped: "outline",
} as const satisfies Record<WebhookDeliveryStatus, string>

/** A waiting or sending delivery is still being worked on; only a finished one can be sent again. */
const LIVE_STATUSES: ReadonlySet<WebhookDeliveryStatus> = new Set(
  LIVE_WEBHOOK_DELIVERY_STATUSES,
)
const LIVE_REFETCH_MS = 5000

type HistoryScope = { webhookId: string; workspaceId: string }

const DETAIL_CLASS_NAME = "flex flex-col gap-3 border-t bg-muted/30 p-3 text-sm"

/** Why a delivery failed: from the list itself, so every member who sees the history sees it. */
function DeliveryDiagnostics({
  delivery,
}: {
  delivery: PublicWebhookDelivery
}) {
  const t = useTranslations()
  return (
    <>
      {delivery.lastError ? (
        <div>
          <p className="font-medium">{t("webhooks.history.lastError")}</p>
          <p className="break-words text-destructive">{delivery.lastError}</p>
        </div>
      ) : null}
      {delivery.lastResponseStatus === null ? null : (
        <p className="text-muted-foreground">
          {t("webhooks.history.responseStatus", {
            status: delivery.lastResponseStatus,
          })}
        </p>
      )}
    </>
  )
}

function DeliveryDetail({
  delivery,
  scope,
}: {
  delivery: PublicWebhookDelivery
  scope: HistoryScope
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const detail = useQuery(
    orpc.webhooksAPI.getWebhookDeliveryAuthenticatedAPI.queryOptions({
      input: {
        workspaceId: scope.workspaceId,
        id: scope.webhookId,
        deliveryId: delivery.id,
      },
    }),
  )
  const resend = useAction(
    resendWebhookDeliveryAction.bind(null, scope.workspaceId, scope.webhookId),
    {
      onSuccess: () => {
        toast.success(t("webhooks.history.resent"))
        queryClient.invalidateQueries({ queryKey: orpc.webhooksAPI.key() })
      },
      onError: ({ error }) => {
        // The action answers a refusal in words; anything else is generic.
        toast.error(error.serverError ?? t("webhooks.history.resendFailed"))
      },
    },
  )

  return (
    <div className={DETAIL_CLASS_NAME}>
      <DeliveryDiagnostics delivery={delivery} />
      <div>
        <p className="font-medium">{t("webhooks.history.payload")}</p>
        {detail.isPending ? <Skeleton className="mt-1 h-24 w-full" /> : null}
        {detail.isError ? (
          <p className="text-destructive" role="alert">
            {t("webhooks.history.payloadError")}
          </p>
        ) : null}
        {detail.data ? (
          <pre className="mt-1 max-h-72 overflow-auto rounded-md border bg-background p-2 font-mono text-xs">
            {JSON.stringify(detail.data.payload, null, 2)}
          </pre>
        ) : null}
      </div>
      {LIVE_STATUSES.has(delivery.status) ? null : (
        <div>
          <Button
            disabled={resend.isPending}
            onClick={() => resend.execute({ deliveryId: delivery.id })}
            size="sm"
            type="button"
            variant="outline"
          >
            {resend.isPending ? (
              <Loader2Icon className="animate-spin" />
            ) : (
              <SendIcon />
            )}
            {t("actions.resend")}
          </Button>
        </div>
      )}
    </div>
  )
}

function DeliverySummary({ delivery }: { delivery: PublicWebhookDelivery }) {
  const t = useTranslations()
  const format = useFormatter()
  return (
    <>
      <span className="min-w-0 flex-1 font-medium">
        {t(eventLabelKeys[delivery.event])}
      </span>
      <Badge variant={statusBadgeVariants[delivery.status]}>
        {t(statusLabelKeys[delivery.status])}
      </Badge>
      <span className="text-muted-foreground text-xs">
        {t("webhooks.history.attempts", { count: delivery.attemptCount })}
      </span>
      <time
        className="text-muted-foreground text-xs"
        dateTime={delivery.createdAt.toISOString()}
      >
        {format.dateTime(delivery.createdAt, {
          dateStyle: "medium",
          timeStyle: "medium",
        })}
      </time>
    </>
  )
}

const ROW_CLASS_NAME =
  "flex w-full flex-wrap items-center gap-x-3 gap-y-1 p-3 text-start text-sm"

function DeliveryRow({
  canInspect,
  delivery,
  scope,
}: {
  canInspect: boolean
  delivery: PublicWebhookDelivery
  scope: HistoryScope
}) {
  // A delivery's payload is the message content it sent, and a resend sends it again: workspace admins only.
  if (!canInspect) {
    const hasDiagnostics =
      Boolean(delivery.lastError) || delivery.lastResponseStatus !== null
    return (
      <li>
        <div className={ROW_CLASS_NAME}>
          <DeliverySummary delivery={delivery} />
        </div>
        {hasDiagnostics ? (
          <div className={DETAIL_CLASS_NAME}>
            <DeliveryDiagnostics delivery={delivery} />
          </div>
        ) : null}
      </li>
    )
  }
  return (
    <li>
      <Collapsible>
        <CollapsibleTrigger
          className={`group ${ROW_CLASS_NAME} hover:bg-muted/50`}
        >
          <ChevronDownIcon className="size-4 shrink-0 transition-transform group-data-panel-open:rotate-180" />
          <DeliverySummary delivery={delivery} />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <DeliveryDetail delivery={delivery} scope={scope} />
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/** The last 3 days of deliveries of one webhook: filter, read what was sent and why it failed, send it again. */
export function WebhookDeliveryHistory({
  canInspect,
  ...scope
}: HistoryScope & {
  /** A workspace admin may read a delivery's payload and send it again; any other member sees the rows only. */
  canInspect: boolean
}) {
  const t = useTranslations()
  const [status, setStatus] = useState<WebhookDeliveryStatus | typeof ALL>(ALL)
  const [event, setEvent] = useState<WebhookDeliveryEventType | typeof ALL>(ALL)

  const history = useInfiniteQuery(
    orpc.webhooksAPI.listWebhookDeliveriesAuthenticatedAPI.infiniteOptions({
      input: (cursor: string | undefined) => ({
        workspaceId: scope.workspaceId,
        id: scope.webhookId,
        status: status === ALL ? undefined : status,
        event: event === ALL ? undefined : event,
        limit: PAGE_SIZE,
        cursor,
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      // Rows still waiting or sending change on their own: refresh only while one is on screen.
      refetchInterval: (query) =>
        query.state.data?.pages.some((page) =>
          page.items.some((item) => LIVE_STATUSES.has(item.status)),
        )
          ? LIVE_REFETCH_MS
          : false,
    }),
  )
  const deliveries = history.data?.pages.flatMap((page) => page.items) ?? []

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <FilterSelect
          label={t("webhooks.history.filterStatus")}
          onChange={setStatus}
          options={[
            { value: ALL, label: t("webhooks.history.allStatuses") },
            ...webhookDeliveryStatuses.options.map((value) => ({
              value,
              label: t(statusLabelKeys[value]),
            })),
          ]}
          value={status}
        />
        <FilterSelect
          label={t("webhooks.history.filterEvent")}
          onChange={setEvent}
          options={[
            { value: ALL, label: t("webhooks.history.allEvents") },
            ...webhookDeliveryEventTypes.options.map((value) => ({
              value,
              label: t(eventLabelKeys[value]),
            })),
          ]}
          value={event}
        />
        <p className="text-muted-foreground text-xs sm:ms-auto">
          {t("webhooks.history.retention")}
          {canInspect ? null : ` ${t("webhooks.history.adminOnlyHint")}`}
        </p>
      </div>

      {history.isPending ? (
        <div aria-busy="true" className="flex flex-col gap-2">
          {SKELETON_ROW_KEYS.map((key) => (
            <Skeleton className="h-11 w-full" key={key} />
          ))}
        </div>
      ) : null}

      {history.isError ? (
        <div className="flex items-center gap-3">
          <p className="text-destructive text-sm" role="alert">
            {t("webhooks.history.error")}
          </p>
          <Button onClick={() => history.refetch()} size="sm" variant="outline">
            {t("actions.retry")}
          </Button>
        </div>
      ) : null}

      {history.isSuccess && deliveries.length === 0 ? (
        <div className="rounded-md border border-dashed p-6 text-center">
          <p className="font-medium text-sm">{t("webhooks.history.empty")}</p>
          <p className="mt-1 text-muted-foreground text-xs">
            {t("webhooks.history.emptyHint")}
          </p>
        </div>
      ) : null}

      {deliveries.length > 0 ? (
        <ul className="flex flex-col divide-y rounded-md border">
          {deliveries.map((delivery) => (
            <DeliveryRow
              canInspect={canInspect}
              delivery={delivery}
              key={delivery.id}
              scope={scope}
            />
          ))}
        </ul>
      ) : null}

      {history.hasNextPage ? (
        <div>
          <Button
            disabled={history.isFetchingNextPage}
            onClick={() => history.fetchNextPage()}
            variant="outline"
          >
            {history.isFetchingNextPage ? (
              <Loader2Icon className="animate-spin" />
            ) : null}
            {t("actions.loadMore")}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
