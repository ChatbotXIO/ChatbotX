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
import type { TiktokPersonalHistorySyncResource } from "../schema/resource"

type Run = NonNullable<TiktokPersonalHistorySyncResource["run"]>

const POLL_INTERVAL_MS = 5000

const LIVE_STATUSES = new Set(["init", "running"])

const STATUS_KEYS = {
  succeeded: "tiktokPersonal.historySync.status.succeeded",
  partial: "tiktokPersonal.historySync.status.partial",
  failed: "tiktokPersonal.historySync.status.failed",
} as const

/** While a run is live, its status line follows the phase. */
const PHASE_KEYS = {
  waiting_listener: "tiktokPersonal.historySync.status.waiting",
  listing: "tiktokPersonal.historySync.status.listing",
  syncing: "tiktokPersonal.historySync.status.running",
} as const

/** The error the worker writes when TikTok refused the login. */
const SESSION_EXPIRED_ERROR = "session_expired"

const isLive = (data: TiktokPersonalHistorySyncResource | undefined) =>
  Boolean(data?.run && LIVE_STATUSES.has(data.run.status))

const FINISHED_OK_STATUSES = new Set(["succeeded", "partial"])

/**
 * Whether a run just started has got going: `started` once messages are
 * imported (or it already finished well between two polls), `failed` when it
 * ended without that, `pending` while it still waits for the account.
 */
const syncStartOutcome = (run: Run): "pending" | "started" | "failed" => {
  if (run.phase === "syncing" || FINISHED_OK_STATUSES.has(run.status)) {
    return "started"
  }
  return LIVE_STATUSES.has(run.status) ? "pending" : "failed"
}

const statusKeyOf = (run: Run) => {
  if (LIVE_STATUSES.has(run.status) && run.phase !== "done") {
    return PHASE_KEYS[run.phase]
  }
  return (
    STATUS_KEYS[run.status as keyof typeof STATUS_KEYS] ?? STATUS_KEYS.failed
  )
}

/**
 * Old message sync of one personal TikTok account: start it (with whether the
 * AI may read the old messages), follow its progress, or stop it. Opened from
 * the account row, and once by itself after a new account is connected.
 */
export function TiktokPersonalHistorySyncDialog({
  workspaceId,
  accountId,
  open,
  onOpenChange,
  onNeedsRescan,
}: {
  workspaceId: string
  accountId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The run stopped because TikTok refused the login: a QR scan is due. */
  onNeedsRescan?: () => void
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const aiCheckboxId = useId()
  // `null` until the user ticks the box: it shows the stored choice, so
  // syncing again never turns that choice off by itself.
  const [aiChoice, setAiChoice] = useState<boolean | null>(null)
  // Set after Start: the dialog stays open until messages start coming in,
  // then closes by itself (a run that fails first stays open, with its error).
  const [awaitingSyncStart, setAwaitingSyncStart] = useState(false)

  const queryOptions = orpc.tiktokPersonalAPI.getHistorySync.queryOptions({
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
      toast.success(t("tiktokPersonal.historySync.started"))
      onOpenChange(false)
    }
  }, [awaitingSyncStart, data?.run, onOpenChange, t])

  const setSync = useMutation(
    orpc.tiktokPersonalAPI.setHistorySync.mutationOptions({
      onSuccess: (next) => {
        queryClient.setQueryData(queryOptions.queryKey, next)
        setAiChoice(null)
        if (next.enabled) {
          // Close only once messages start coming in.
          setAwaitingSyncStart(true)
          return
        }
        setAwaitingSyncStart(false)
        toast.success(t("tiktokPersonal.historySync.stopped"))
      },
      onError: (error) =>
        toast.error(error.message || t("tiktokPersonal.errors.generic")),
    }),
  )

  const live = isLive(data)
  const sessionExpired =
    !live && data?.run?.error === SESSION_EXPIRED_ERROR && onNeedsRescan

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("tiktokPersonal.historySync.title")}</DialogTitle>
          <DialogDescription>
            {t("tiktokPersonal.historySync.description")}
          </DialogDescription>
        </DialogHeader>

        {syncQuery.isPending ? (
          <Loader2Icon className="mx-auto animate-spin" />
        ) : (
          <div className="flex flex-col gap-3 text-sm">
            <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
              <li>{t("tiktokPersonal.historySync.noteWindow")}</li>
              <li>{t("tiktokPersonal.historySync.noteNoAutomation")}</li>
              <li>{t("tiktokPersonal.historySync.noteListener")}</li>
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
                  {t("tiktokPersonal.historySync.aiReads")}
                </Label>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button onClick={() => handleOpenChange(false)} variant="ghost">
            {t("tiktokPersonal.historySync.close")}
          </Button>
          {sessionExpired && (
            <Button
              onClick={() => {
                handleOpenChange(false)
                onNeedsRescan()
              }}
              variant="outline"
            >
              {t("tiktokPersonal.reconnect")}
            </Button>
          )}
          {live ? (
            <Button
              disabled={setSync.isPending}
              onClick={() =>
                setSync.mutate({ workspaceId, id: accountId, enabled: false })
              }
              variant="destructive"
            >
              {setSync.isPending && <Loader2Icon className="animate-spin" />}
              {t("tiktokPersonal.historySync.stop")}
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
                  ? "tiktokPersonal.historySync.startAgain"
                  : "tiktokPersonal.historySync.start",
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
  return (
    <div className="flex flex-col gap-1 rounded-md border p-3">
      <div className="flex items-center gap-2 font-medium">
        {LIVE_STATUSES.has(run.status) && (
          <Loader2Icon className="size-4 animate-spin" />
        )}
        {t(statusKeyOf(run))}
      </div>
      {run.chatsTotal > 0 && (
        <div className="text-muted-foreground">
          {t("tiktokPersonal.historySync.progress", {
            done: run.chatsDone,
            total: run.chatsTotal,
          })}
        </div>
      )}
      {run.phase !== "waiting_listener" && (
        <div className="text-muted-foreground">
          {t("tiktokPersonal.historySync.counts", {
            contacts: run.importedContactCount,
            messages: run.importedMessageCount,
          })}
        </div>
      )}
      {run.error && run.status !== "succeeded" && (
        <Alert variant="destructive">
          <AlertDescription>
            {run.error === SESSION_EXPIRED_ERROR
              ? t("tiktokPersonal.historySync.sessionExpired")
              : run.error}
          </AlertDescription>
        </Alert>
      )}
    </div>
  )
}
