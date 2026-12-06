"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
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
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useId, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import type { ZaloPersonalHistorySyncResource } from "../schema/resource"

type Run = NonNullable<ZaloPersonalHistorySyncResource["run"]>

const POLL_INTERVAL_MS = 5000

const LIVE_STATUSES = new Set(["init", "running"])

const STATUS_KEYS: Record<string, string> = {
  succeeded: "zaloPersonal.historySync.status.succeeded",
  partial: "zaloPersonal.historySync.status.partial",
  failed: "zaloPersonal.historySync.status.failed",
}

/** While a run is live, its status line follows the phase. */
const PHASE_KEYS: Record<string, string> = {
  waiting_listener: "zaloPersonal.historySync.status.waiting",
  waiting_phone: "zaloPersonal.historySync.status.confirmOnPhone",
  syncing: "zaloPersonal.historySync.status.running",
}

/** `phone:<reason>` errors the worker writes, as readable messages. */
const PHONE_ERROR_KEYS: Record<string, string> = {
  rejected: "zaloPersonal.historySync.phoneError.rejected",
  phone_busy: "zaloPersonal.historySync.phoneError.busy",
  phone_low_storage: "zaloPersonal.historySync.phoneError.lowStorage",
  phone_logged_out: "zaloPersonal.historySync.phoneError.loggedOut",
  confirm_timeout: "zaloPersonal.historySync.phoneError.timeout",
  batch_timeout: "zaloPersonal.historySync.phoneError.timeout",
  transfer_error: "zaloPersonal.historySync.phoneError.transfer",
}

const PHONE_ERROR_PREFIX = "phone:"

const isLive = (data: ZaloPersonalHistorySyncResource | undefined) =>
  Boolean(data?.run && LIVE_STATUSES.has(data.run.status))

const FINISHED_OK_STATUSES = new Set(["succeeded", "partial"])

/**
 * Whether a run just started has got past the phone: `started` once messages
 * arrive (or it already finished well between two polls), `failed` when it
 * ended without that, `pending` while it still waits.
 */
const syncStartOutcome = (run: Run): "pending" | "started" | "failed" => {
  if (run.phase === "syncing" || FINISHED_OK_STATUSES.has(run.status)) {
    return "started"
  }
  return LIVE_STATUSES.has(run.status) ? "pending" : "failed"
}

/**
 * Old message sync of one personal Zalo account: start it (with whether the
 * AI may read the old messages), follow its progress, or stop it. Opened from
 * the account row, and once by itself after a new account is connected.
 */
export function ZaloPersonalHistorySyncDialog({
  workspaceId,
  accountId,
  open,
  onOpenChange,
  onProxyRequired,
}: {
  workspaceId: string
  accountId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The channel has no proxy (removed meanwhile): sync needs one first. */
  onProxyRequired?: () => void
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const aiCheckboxId = useId()
  // `null` until the user ticks the box: it shows the stored choice, so
  // syncing again never turns that choice off by itself.
  const [aiChoice, setAiChoice] = useState<boolean | null>(null)
  // Set after Start: the dialog stays open (showing "confirm on the phone")
  // until the phone confirms and messages start arriving.
  const [awaitingSyncStart, setAwaitingSyncStart] = useState(false)

  const queryOptions = orpc.zaloPersonalAPI.getHistorySync.queryOptions({
    input: { workspaceId, id: accountId },
    enabled: open,
    refetchInterval: (query) =>
      isLive(query.state.data) ? POLL_INTERVAL_MS : false,
  })
  const syncQuery = useQuery(queryOptions)
  const data = syncQuery.data
  const aiReadsSyncedHistory = aiChoice ?? data?.aiReadsSyncedHistory ?? false

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setAiChoice(null)
      setAwaitingSyncStart(false)
    }
    onOpenChange(next)
  }

  useEffect(() => {
    if (!(awaitingSyncStart && data?.run)) {
      return
    }
    const outcome = syncStartOutcome(data.run)
    if (outcome === "pending") {
      return
    }
    setAwaitingSyncStart(false)
    if (outcome === "started") {
      toast.success(t("zaloPersonal.historySync.started"))
      onOpenChange(false)
    }
  }, [awaitingSyncStart, data?.run, onOpenChange, t])

  const setSync = useMutation(
    orpc.zaloPersonalAPI.setHistorySync.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(queryOptions.queryKey, next)
        setAiChoice(null)
        if (next.enabled) {
          // Close only once the phone has confirmed and messages flow in.
          setAwaitingSyncStart(true)
          return
        }
        setAwaitingSyncStart(false)
        toast.success(t("zaloPersonal.historySync.stopped"))
      },
      onError: (error) => {
        if ("code" in error && error.code === "zaloPersonalProxyRequired") {
          toast.error(t("zaloPersonal.syncOffer.proxyNote"))
          onProxyRequired?.()
          return
        }
        toast.error(error.message || t("zaloPersonal.errors.generic"))
      },
    }),
  )

  const live = isLive(data)

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("zaloPersonal.historySync.title")}</DialogTitle>
          <DialogDescription>
            {t("zaloPersonal.historySync.description")}
          </DialogDescription>
        </DialogHeader>

        {syncQuery.isPending ? (
          <Loader2Icon className="mx-auto animate-spin" />
        ) : (
          <div className="flex flex-col gap-3 text-sm">
            <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
              <li>{t("zaloPersonal.historySync.noteWindow")}</li>
              <li>{t("zaloPersonal.historySync.noteNoAutomation")}</li>
              <li>{t("zaloPersonal.historySync.noteListener")}</li>
            </ul>

            {data?.run && <RunProgress run={data.run} />}

            {!live && (
              <div className="flex items-center gap-2">
                <Checkbox
                  checked={aiReadsSyncedHistory}
                  id={aiCheckboxId}
                  onCheckedChange={(checked) => setAiChoice(checked === true)}
                />
                <Label htmlFor={aiCheckboxId}>
                  {t("zaloPersonal.historySync.aiReads")}
                </Label>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button onClick={() => handleOpenChange(false)} variant="ghost">
            {t("zaloPersonal.historySync.close")}
          </Button>
          {live ? (
            <Button
              disabled={setSync.isPending}
              onClick={() =>
                setSync.mutate({ workspaceId, id: accountId, enabled: false })
              }
              variant="destructive"
            >
              {setSync.isPending && <Loader2Icon className="animate-spin" />}
              {t("zaloPersonal.historySync.stop")}
            </Button>
          ) : (
            <Button
              disabled={setSync.isPending || syncQuery.isPending}
              onClick={() =>
                setSync.mutate({
                  workspaceId,
                  id: accountId,
                  enabled: true,
                  aiReadsSyncedHistory,
                })
              }
            >
              {setSync.isPending && <Loader2Icon className="animate-spin" />}
              {t(
                data?.run
                  ? "zaloPersonal.historySync.startAgain"
                  : "zaloPersonal.historySync.start",
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RunProgress({ run }: { run: Run }) {
  const t = useTranslations()
  const statusKey =
    PHASE_KEYS[run.phase] ?? STATUS_KEYS[run.status] ?? STATUS_KEYS.failed
  const phoneErrorKey = run.error?.startsWith(PHONE_ERROR_PREFIX)
    ? PHONE_ERROR_KEYS[run.error.slice(PHONE_ERROR_PREFIX.length)]
    : undefined
  return (
    <div className="flex flex-col gap-1 rounded-md border p-3">
      <div className="flex items-center gap-2 font-medium">
        {LIVE_STATUSES.has(run.status) && (
          <Loader2Icon className="size-4 animate-spin" />
        )}
        {t(statusKey)}
      </div>
      {run.phase !== "waiting_listener" && (
        <div className="text-muted-foreground">
          {t("zaloPersonal.historySync.counts", {
            contacts: run.importedContactCount,
            messages: run.importedMessageCount,
          })}
        </div>
      )}
      {run.error && run.status !== "succeeded" && (
        <Alert variant="destructive">
          <AlertDescription>
            {phoneErrorKey ? t(phoneErrorKey) : run.error}
          </AlertDescription>
        </Alert>
      )}
    </div>
  )
}
