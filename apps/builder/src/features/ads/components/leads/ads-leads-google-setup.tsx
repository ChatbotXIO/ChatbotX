"use client"

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@chatbotx.io/ui/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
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
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  CheckCircle2Icon,
  CopyIcon,
  KeyRoundIcon,
  Loader2Icon,
  Trash2Icon,
} from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import { toast } from "sonner"
import { useCopyToClipboard } from "usehooks-ts"
import { orpc } from "@/lib/orpc/query"
import { leadErrorKey } from "../../lib/lead-view"

/** While no test lead has arrived, the screen asks again this often; afterwards less often, so a later delivery still shows. */
const WAITING_POLL_MS = 5000
const SETTLED_POLL_MS = 30_000

const STEP_KEYS = [
  "ads.leads.google.steps.url",
  "ads.leads.google.steps.key",
  "ads.leads.google.steps.test",
] as const

type Endpoint = {
  id: string
  url: string
  keyHint: string
  adAccountId: string
  adAccountName: string | null
  previousKeyValidUntil: Date | null
  lastReceivedAt: Date | null
  lastTestReceivedAt: Date | null
}

/** A read-only value with its copy button: the URL and the key are pasted into Google Ads. */
function CopyField({ label, value }: { label: string; value: string }) {
  const t = useTranslations()
  const [, copy] = useCopyToClipboard()
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-medium text-sm">{label}</span>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          aria-label={label}
          className="min-h-11 font-mono text-xs sm:text-sm"
          onFocus={(event) => event.currentTarget.select()}
          readOnly
          value={value}
        />
        <Button
          className="min-h-11 shrink-0"
          onClick={() =>
            copy(value).then(() =>
              toast.success(t("messages.copiedToClipboard")),
            )
          }
          type="button"
          variant="outline"
        >
          <CopyIcon aria-hidden="true" className="size-4" />
          {t("actions.copy")}
        </Button>
      </div>
    </div>
  )
}

/** What Google Ads has delivered so far: waiting for the test, the test lead received, the last lead. */
function DeliveryStatus({ endpoint }: { endpoint: Endpoint }) {
  const t = useTranslations()
  const format = useFormatter()
  const when = (date: Date) =>
    format.dateTime(date, { dateStyle: "medium", timeStyle: "short" })
  if (!endpoint.lastTestReceivedAt) {
    return (
      <p
        aria-live="polite"
        className="flex items-center gap-2 text-muted-foreground text-sm"
      >
        <Loader2Icon
          aria-hidden="true"
          className="size-4 animate-spin motion-reduce:animate-none"
        />
        {t("ads.leads.google.status.waiting")}
      </p>
    )
  }
  return (
    <div aria-live="polite" className="flex flex-col gap-1 text-sm">
      <p className="flex items-center gap-2 font-medium text-emerald-700 dark:text-emerald-400">
        <CheckCircle2Icon aria-hidden="true" className="size-4" />
        {t("ads.leads.google.status.testReceived", {
          time: when(endpoint.lastTestReceivedAt),
        })}
      </p>
      <p className="text-muted-foreground">
        {t("ads.leads.google.status.testHidden")}
      </p>
      {endpoint.lastReceivedAt ? (
        <p className="text-muted-foreground">
          {t("ads.leads.google.status.lastDelivery", {
            time: when(endpoint.lastReceivedAt),
          })}
        </p>
      ) : null}
    </div>
  )
}

function ConfirmButton({
  confirmKey,
  descriptionKey,
  icon,
  isPending,
  onConfirm,
  titleKey,
  triggerKey,
}: {
  confirmKey: string
  descriptionKey: string
  icon: React.ReactNode
  isPending: boolean
  onConfirm: () => void
  titleKey: string
  triggerKey: string
}) {
  const t = useTranslations()
  return (
    <AlertDialog>
      <AlertDialogTrigger
        render={
          <Button
            className="min-h-11"
            size="sm"
            type="button"
            variant="outline"
          />
        }
      >
        {icon}
        {t(triggerKey)}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(titleKey)}</AlertDialogTitle>
          <AlertDialogDescription>{t(descriptionKey)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("actions.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={isPending}
            onClick={(event) => {
              event.preventDefault()
              onConfirm()
            }}
          >
            {t(confirmKey)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/**
 * Ads > Leads > Google lead forms: the address Google Ads delivers leads to. The URL is always
 * shown; the key only right after it was made (the server keeps its hash only). "Send test
 * data" in Google Ads shows up here as a received test lead.
 */
export function AdsLeadsGoogleSetup({ workspaceId }: { workspaceId: string }) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const [shownKey, setShownKey] = useState<{
    endpointId: string
    key: string
  } | null>(null)
  const list = useQuery({
    ...orpc.adsAPI.listLeadWebhookEndpoints.queryOptions({
      input: { workspaceId },
    }),
    refetchInterval: (query) =>
      query.state.data?.items.some((item) => !item.lastTestReceivedAt)
        ? WAITING_POLL_MS
        : SETTLED_POLL_MS,
  })
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: orpc.adsAPI.key() })
  const onError = (error: unknown) => toast.error(t(leadErrorKey(error)))
  const create = useMutation(
    orpc.adsAPI.createLeadWebhookEndpoint.mutationOptions({
      onSuccess: (created) => {
        setShownKey(
          created.key ? { endpointId: created.id, key: created.key } : null,
        )
        refresh()
      },
      onError,
    }),
  )
  const rotate = useMutation(
    orpc.adsAPI.rotateLeadWebhookEndpointKey.mutationOptions({
      onSuccess: (rotated) => {
        setShownKey(
          rotated.key ? { endpointId: rotated.id, key: rotated.key } : null,
        )
        refresh()
      },
      onError,
    }),
  )
  const remove = useMutation(
    orpc.adsAPI.deleteLeadWebhookEndpoint.mutationOptions({
      onSuccess: () => {
        setShownKey(null)
        refresh()
        toast.success(t("ads.leads.google.deleted"))
      },
      onError,
    }),
  )

  if (list.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-3">
        <Skeleton className="h-24" />
        <Skeleton className="h-40" />
      </div>
    )
  }
  if (list.isError) {
    return (
      <Alert role="alert">
        <AlertTitle>{t("ads.leads.google.loadError.title")}</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          {t("ads.leads.google.loadError.body")}
          <Button
            onClick={() => list.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            {t("ads.leads.retry")}
          </Button>
        </AlertDescription>
      </Alert>
    )
  }
  const { items } = list.data
  const makeButton = (
    <Button
      className="min-h-11 self-start"
      disabled={create.isPending}
      onClick={() => create.mutate({ workspaceId, network: "google" })}
      type="button"
      variant={items.length === 0 ? "default" : "outline"}
    >
      {create.isPending ? (
        <Loader2Icon
          aria-hidden="true"
          className="size-4 animate-spin motion-reduce:animate-none"
        />
      ) : null}
      {t("ads.leads.google.create")}
    </Button>
  )
  if (items.length === 0) {
    return (
      <section
        aria-labelledby="google-leads-title"
        className="flex flex-col items-start gap-3 rounded-lg border p-4 sm:p-6"
      >
        <h2 className="font-semibold text-base" id="google-leads-title">
          {t("ads.leads.google.title")}
        </h2>
        <p className="max-w-prose text-muted-foreground text-sm">
          {t("ads.leads.google.intro")}
        </p>
        {makeButton}
      </section>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      {items.map((endpoint) => (
        <EndpointCard
          endpoint={endpoint}
          isDeleting={remove.isPending}
          isRotating={rotate.isPending}
          key={endpoint.id}
          onDelete={() =>
            remove.mutate({ workspaceId, endpointId: endpoint.id })
          }
          onRotate={() =>
            rotate.mutate({ workspaceId, endpointId: endpoint.id })
          }
          shownKey={shownKey?.endpointId === endpoint.id ? shownKey.key : null}
        />
      ))}
      {/* A reconnected Google Ads account has no address yet; one that has one is refused (409). */}
      {makeButton}
    </div>
  )
}

/** One Google Ads account's address: how to set it up, its URL and key, and what Google has delivered. */
function EndpointCard({
  endpoint,
  isDeleting,
  isRotating,
  onDelete,
  onRotate,
  shownKey,
}: {
  endpoint: Endpoint
  isDeleting: boolean
  isRotating: boolean
  onDelete: () => void
  onRotate: () => void
  shownKey: string | null
}) {
  const t = useTranslations()
  const titleId = `google-leads-title-${endpoint.id}`
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-5 rounded-lg border p-4 sm:p-6"
    >
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold text-base" id={titleId}>
          {t("ads.leads.google.title")}
        </h2>
        <p className="text-muted-foreground text-sm">
          {t("ads.leads.google.account", {
            account: endpoint.adAccountName ?? endpoint.adAccountId,
          })}
        </p>
      </div>

      <ol className="flex list-decimal flex-col gap-1 ps-5 text-sm">
        {STEP_KEYS.map((stepKey) => (
          <li key={stepKey}>{t(stepKey)}</li>
        ))}
      </ol>

      <CopyField label={t("ads.leads.google.urlLabel")} value={endpoint.url} />

      {shownKey ? (
        <div className="flex flex-col gap-2">
          <CopyField label={t("ads.leads.google.keyLabel")} value={shownKey} />
          <p
            className="text-amber-700 text-sm dark:text-amber-400"
            role="status"
          >
            {t("ads.leads.google.keyOnce")}
          </p>
        </div>
      ) : (
        <p className="flex items-center gap-2 text-sm">
          <KeyRoundIcon aria-hidden="true" className="size-4" />
          {t("ads.leads.google.keyHidden", { hint: endpoint.keyHint })}
        </p>
      )}
      {endpoint.previousKeyValidUntil ? (
        <p className="text-muted-foreground text-sm">
          <PreviousKeyNote until={endpoint.previousKeyValidUntil} />
        </p>
      ) : null}

      <DeliveryStatus endpoint={endpoint} />

      <div className="flex flex-wrap gap-2">
        <ConfirmButton
          confirmKey="ads.leads.google.rotate.confirm"
          descriptionKey="ads.leads.google.rotate.description"
          icon={<KeyRoundIcon aria-hidden="true" className="size-4" />}
          isPending={isRotating}
          onConfirm={onRotate}
          titleKey="ads.leads.google.rotate.title"
          triggerKey="ads.leads.google.rotate.button"
        />
        <ConfirmButton
          confirmKey="ads.leads.google.delete.confirm"
          descriptionKey="ads.leads.google.delete.description"
          icon={<Trash2Icon aria-hidden="true" className="size-4" />}
          isPending={isDeleting}
          onConfirm={onDelete}
          titleKey="ads.leads.google.delete.title"
          triggerKey="ads.leads.google.delete.button"
        />
      </div>
    </section>
  )
}

function PreviousKeyNote({ until }: { until: Date }) {
  const t = useTranslations()
  const format = useFormatter()
  return t("ads.leads.google.previousKey", {
    time: format.dateTime(until, { dateStyle: "medium", timeStyle: "short" }),
  })
}
