"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Loader2Icon, RefreshCwIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { orpc } from "@/lib/orpc/query"
import type { ZaloPersonalQrLoginResource } from "../schema/resource"
import { useInvalidateZaloPersonal } from "./use-invalidate-zalo-personal"

const POLL_INTERVAL_MS = 2000

const FINISHED_STATUSES: ReadonlySet<ZaloPersonalQrLoginResource["status"]> =
  new Set(["connected", "expired", "declined", "cancelled", "failed"])

const isFinished = (login: ZaloPersonalQrLoginResource | undefined) =>
  login ? FINISHED_STATUSES.has(login.status) : false

const ERROR_KEYS = {
  channelDuplicated: "zaloPersonal.qr.errors.channelDuplicated",
  channelLimitReached: "zaloPersonal.qr.errors.channelLimitReached",
  qrNotReady: "zaloPersonal.qr.errors.qrNotReady",
  unknown: "zaloPersonal.qr.errors.unknown",
} as const

/** Seconds left before the QR expires, ticking once a second. */
const useSecondsLeft = (
  expiresAt: string | null | undefined,
): number | null => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!expiresAt) {
      return
    }
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [expiresAt])
  if (!expiresAt) {
    return null
  }
  return Math.max(0, Math.round((Date.parse(expiresAt) - now) / 1000))
}

/**
 * Connects a personal Zalo account by QR: opening the dialog starts a login
 * the worker drives; the dialog polls it, shows the QR and the scan, and
 * cancels it when closed before it finished.
 */
export function ZaloPersonalQrDialog({
  workspaceId,
  accountId,
  open,
  onOpenChange,
  onConnected,
}: {
  workspaceId: string
  /** A re-scan of this account: the login goes through its own proxy. */
  accountId?: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** After a login connected (a new account or a renewed one). */
  onConnected?: (login: ZaloPersonalQrLoginResource) => void
}) {
  const t = useTranslations()
  const invalidateAccounts = useInvalidateZaloPersonal()
  const invalidateInboxes = useInvalidateInboxes()
  const [loginId, setLoginId] = useState<string | null>(null)
  const handledLoginId = useRef<string | null>(null)

  const start = useMutation(
    orpc.zaloPersonalAPI.startQrLogin.mutationOptions({
      onSuccess: (login) => setLoginId(login.id),
      onError: (error) =>
        toast.error(error.message || t("zaloPersonal.errors.generic")),
    }),
  )
  const cancel = useMutation(
    orpc.zaloPersonalAPI.cancelQrLogin.mutationOptions(),
  )

  const loginQuery = useQuery(
    orpc.zaloPersonalAPI.getQrLogin.queryOptions({
      input: { workspaceId, id: loginId ?? "" },
      enabled: Boolean(loginId) && open,
      refetchInterval: (query) =>
        isFinished(query.state.data) ? false : POLL_INTERVAL_MS,
    }),
  )
  const login = loginQuery.data
  const secondsLeft = useSecondsLeft(
    login?.status === "qr" ? login.qrExpiresAt : null,
  )

  const { reset: resetStart } = start
  // The next opening starts a fresh login.
  const resetAndClose = useCallback(() => {
    setLoginId(null)
    resetStart()
    onOpenChange(false)
  }, [resetStart, onOpenChange])

  const startLogin = useCallback(() => {
    setLoginId(null)
    start.mutate({ workspaceId, accountId: accountId ?? undefined })
  }, [start, workspaceId, accountId])

  // One login per opening of the dialog.
  useEffect(() => {
    if (open && !loginId && start.isIdle) {
      startLogin()
    }
  }, [open, loginId, start.isIdle, startLogin])

  // A connected login is announced once, then the dialog closes.
  useEffect(() => {
    if (login?.status !== "connected" || handledLoginId.current === login.id) {
      return
    }
    handledLoginId.current = login.id
    toast.success(
      t(login.reconnected ? "zaloPersonal.renewed" : "zaloPersonal.connected"),
    )
    invalidateAccounts()
    invalidateInboxes()
    onConnected?.(login)
    resetAndClose()
  }, [
    login,
    t,
    invalidateAccounts,
    invalidateInboxes,
    onConnected,
    resetAndClose,
  ])

  const handleOpenChange = (next: boolean) => {
    if (next) {
      onOpenChange(true)
      return
    }
    if (loginId && !isFinished(login)) {
      cancel.mutate({ workspaceId, id: loginId })
    }
    resetAndClose()
  }

  const finishedMessage = (() => {
    switch (login?.status) {
      case "expired":
        return t("zaloPersonal.qr.expired")
      case "declined":
        return t("zaloPersonal.qr.declined")
      case "cancelled":
        return t("zaloPersonal.qr.cancelled")
      case "failed":
        return t(ERROR_KEYS[login.errorCode ?? "unknown"])
      default:
        return null
    }
  })()

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("zaloPersonal.qr.title")}</DialogTitle>
          <DialogDescription>
            {t("zaloPersonal.qr.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col items-center gap-3">
          {/* The QR needs a white box in both themes, so its text gets fixed
              dark colours: the theme's own are pale in dark mode. */}
          <div className="flex size-56 items-center justify-center rounded-md border bg-white p-2 text-neutral-900">
            {login?.status === "qr" && login.qrImage ? (
              // biome-ignore lint/performance/noImgElement: a data URL, nothing for next/image to optimize
              <img
                alt={t("zaloPersonal.qr.imageAlt")}
                className="size-full"
                height={208}
                src={`data:image/png;base64,${login.qrImage}`}
                width={208}
              />
            ) : (
              <QrPlaceholder
                finishedMessage={finishedMessage}
                scannedName={
                  login?.status === "scanned" ? login.scannedName : null
                }
                status={login?.status}
              />
            )}
          </div>

          {login?.status === "qr" && secondsLeft !== null && (
            <p className="text-muted-foreground text-sm">
              {t("zaloPersonal.qr.expiresIn", { seconds: secondsLeft })}
            </p>
          )}

          <ol className="list-decimal space-y-1 ps-5 text-sm">
            <li>{t("zaloPersonal.qr.step1")}</li>
            <li>{t("zaloPersonal.qr.step2")}</li>
            <li>{t("zaloPersonal.qr.step3")}</li>
          </ol>

          <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
            <AlertDescription>
              <ul className="list-disc space-y-1 ps-4 text-xs">
                <li>{t("zaloPersonal.qr.noteParallel")}</li>
                <li>{t("zaloPersonal.qr.noteZaloWeb")}</li>
                <li>{t("zaloPersonal.qr.noteOtherBrowser")}</li>
                <li>{t("zaloPersonal.qr.noteReconnect")}</li>
                <li>{t("zaloPersonal.qr.noteRisk")}</li>
              </ul>
            </AlertDescription>
          </Alert>
        </div>

        <DialogFooter>
          <Button
            disabled={start.isPending || !(isFinished(login) || start.isError)}
            onClick={startLogin}
            variant="secondary"
          >
            {start.isPending ? (
              <Loader2Icon className="animate-spin" />
            ) : (
              <RefreshCwIcon />
            )}
            {t("zaloPersonal.qr.newCode")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function QrPlaceholder({
  status,
  scannedName,
  finishedMessage,
}: {
  status: ZaloPersonalQrLoginResource["status"] | undefined
  scannedName: string | null
  finishedMessage: string | null
}) {
  const t = useTranslations()
  if (finishedMessage) {
    return (
      <p className="text-center text-neutral-500 text-sm">{finishedMessage}</p>
    )
  }
  // Scanned: the phone confirms, then the worker logs in and stores the
  // account, which can take a while, so it reads as work in progress.
  if (status === "scanned") {
    return (
      <div className="flex flex-col items-center gap-2 text-center text-sm">
        <Loader2Icon className="animate-spin text-neutral-500" />
        {scannedName
          ? t("zaloPersonal.qr.scannedBy", { name: scannedName })
          : t("zaloPersonal.qr.scanned")}
      </div>
    )
  }
  return (
    <div className="flex flex-col items-center gap-2 text-neutral-500 text-sm">
      <Loader2Icon className="animate-spin" />
      {t("zaloPersonal.qr.preparing")}
    </div>
  )
}
