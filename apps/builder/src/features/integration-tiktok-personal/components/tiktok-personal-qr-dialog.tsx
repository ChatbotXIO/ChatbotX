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
import { useMutation, useQuery } from "@tanstack/react-query"
import { Loader2Icon, RefreshCwIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useCallback, useEffect, useId, useRef, useState } from "react"
import { toast } from "sonner"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import { orpc } from "@/lib/orpc/query"
import type {
  TiktokPersonalAccountResource,
  TiktokPersonalQrLoginResource,
} from "../schema/resource"
import { useTiktokProxyList } from "./tiktok-personal-proxy-input"
import { TiktokPersonalQrVerify } from "./tiktok-personal-qr-verify"
import { useInvalidateTiktokPersonal } from "./use-invalidate-tiktok-personal"

const POLL_INTERVAL_MS = 2000

/**
 * A development build may skip the proxies and go out through the server's
 * own address (a developer's home network); the server refuses it in
 * production.
 */
const CAN_SKIP_PROXIES = process.env.NODE_ENV !== "production"

const FINISHED_STATUSES: ReadonlySet<TiktokPersonalQrLoginResource["status"]> =
  new Set(["connected", "expired", "cancelled", "failed"])

const isFinished = (login: TiktokPersonalQrLoginResource | undefined) =>
  login ? FINISHED_STATUSES.has(login.status) : false

/**
 * The login is gone from the server (404): its state outlived its TTL, e.g.
 * the worker driving it died. It reads as expired, never as still loading.
 */
const isLoginGone = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { status?: unknown }).status === 404

const ERROR_KEYS = {
  channelDuplicated: "tiktokPersonal.qr.errors.channelDuplicated",
  channelLimitReached: "tiktokPersonal.qr.errors.channelLimitReached",
  qrNotReady: "tiktokPersonal.qr.errors.qrNotReady",
  browserMissing: "tiktokPersonal.qr.errors.browserMissing",
  ticketGuardMissing: "tiktokPersonal.qr.errors.ticketGuardMissing",
  proxyFailed: "tiktokPersonal.qr.errors.proxyFailed",
  captchaRequired: "tiktokPersonal.qr.errors.captchaRequired",
  verifyUnsupported: "tiktokPersonal.qr.errors.verifyUnsupported",
  unknown: "tiktokPersonal.qr.errors.unknown",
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

type Step = "proxy" | "qr"

/**
 * Connects a TikTok account by QR in two steps. First the proxies (required:
 * TikTok holds a login from the server's foreign data centre for review and
 * it never completes), tested before they can be used; a re-scan of an
 * account that has proxies skips this step and goes through its own. Then
 * the QR: a login the worker drives (a headless Chrome behind the proxy on
 * TikTok's QR page); the dialog polls it, shows the QR and the scan, and
 * cancels it when closed before it finished.
 */
export function TiktokPersonalQrDialog({
  workspaceId,
  open,
  onOpenChange,
  rescanAccount = null,
  onConnected,
}: {
  workspaceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Re-scan of this account (its login expired). */
  rescanAccount?: TiktokPersonalAccountResource | null
  /** After a login connected (a new account or a renewed one). */
  onConnected?: (login: TiktokPersonalQrLoginResource) => void
}) {
  const t = useTranslations()
  const invalidateAccounts = useInvalidateTiktokPersonal()
  const invalidateInboxes = useInvalidateInboxes()
  const usesStoredProxies = Boolean(rescanAccount?.proxies.length)
  const [step, setStep] = useState<Step>(usesStoredProxies ? "qr" : "proxy")
  // The tested list the login goes through; it holds passwords, so it lives
  // only in this dialog's state and is dropped when the dialog closes.
  const [proxyUrls, setProxyUrls] = useState<string[] | null>(null)
  const [loginId, setLoginId] = useState<string | null>(null)
  const [skipProxies, setSkipProxies] = useState(false)
  // The owner confirms the proxy is set on the phone and TikTok was opened
  // through it: TikTok then knows its address and lets the QR login in
  // without asking to verify them.
  const [phoneUsesProxy, setPhoneUsesProxy] = useState(false)
  const phoneConfirmId = useId()
  const handledLoginId = useRef<string | null>(null)
  const proxyList = useTiktokProxyList({ workspaceId })

  const start = useMutation(
    orpc.tiktokPersonalAPI.startQrLogin.mutationOptions({
      onSuccess: (login) => setLoginId(login.id),
      onError: (error) =>
        toast.error(error.message || t("tiktokPersonal.errors.generic")),
    }),
  )
  const cancel = useMutation(
    orpc.tiktokPersonalAPI.cancelQrLogin.mutationOptions(),
  )

  const loginQuery = useQuery(
    orpc.tiktokPersonalAPI.getQrLogin.queryOptions({
      input: { workspaceId, id: loginId ?? "" },
      enabled: Boolean(loginId) && open,
      refetchInterval: (query) =>
        isFinished(query.state.data) || isLoginGone(query.state.error)
          ? false
          : POLL_INTERVAL_MS,
      retry: (failureCount, error) => !isLoginGone(error) && failureCount < 3,
    }),
  )
  const loginGone = Boolean(loginId) && isLoginGone(loginQuery.error)
  // A vanished login keeps no stale `scanned` spinner on screen.
  const login = loginGone ? undefined : loginQuery.data
  const loginEnded = loginGone || isFinished(login)
  const secondsLeft = useSecondsLeft(
    login?.status === "qr" ||
      login?.status === "scanned" ||
      login?.status === "verify"
      ? login.qrExpiresAt
      : null,
  )

  const { reset: resetStart } = start
  const { reset: resetProxyList } = proxyList
  // The next opening starts afresh, proxies included.
  const resetAndClose = useCallback(() => {
    setLoginId(null)
    setProxyUrls(null)
    setSkipProxies(false)
    setPhoneUsesProxy(false)
    setStep(usesStoredProxies ? "qr" : "proxy")
    resetProxyList()
    resetStart()
    onOpenChange(false)
  }, [resetStart, resetProxyList, onOpenChange, usesStoredProxies])

  const startLogin = useCallback(() => {
    setLoginId(null)
    start.mutate({
      workspaceId,
      ...(proxyUrls ? { proxyUrls } : {}),
      ...(rescanAccount ? { accountId: rescanAccount.id } : {}),
    })
  }, [start, workspaceId, proxyUrls, rescanAccount])

  // One login per opening of the dialog, once its proxies are known.
  const readyToStart =
    step === "qr" && (usesStoredProxies || proxyUrls || skipProxies)
  useEffect(() => {
    if (open && readyToStart && !loginId && start.isIdle) {
      startLogin()
    }
  }, [open, readyToStart, loginId, start.isIdle, startLogin])

  /** Why Continue is off: the proxy is not tested, or the phone not confirmed. */
  const continueBlockedReason = (() => {
    if (!proxyList.testedOk) {
      return t("tiktokPersonal.proxy.testFirst")
    }
    if (!phoneUsesProxy) {
      return t("tiktokPersonal.qr.phoneProxyFirst")
    }
    return null
  })()

  const continueWithoutProxies = () => {
    setProxyUrls(null)
    setSkipProxies(true)
    resetStart()
    setStep("qr")
  }

  const continueWithProxies = () => {
    setProxyUrls(proxyList.lines)
    resetStart()
    setStep("qr")
  }

  /** Back to the proxy step: the running login is cancelled. */
  const changeProxies = () => {
    if (loginId && !loginEnded) {
      cancel.mutate({ workspaceId, id: loginId })
    }
    setLoginId(null)
    setProxyUrls(null)
    setSkipProxies(false)
    resetStart()
    setStep("proxy")
  }

  // A connected login is announced once, then the dialog closes.
  useEffect(() => {
    if (login?.status !== "connected" || handledLoginId.current === login.id) {
      return
    }
    handledLoginId.current = login.id
    toast.success(
      t(
        login.reconnected
          ? "tiktokPersonal.renewed"
          : "tiktokPersonal.connected",
      ),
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
    if (loginId && !loginEnded) {
      cancel.mutate({ workspaceId, id: loginId })
    }
    resetAndClose()
  }

  const finishedMessage = (() => {
    if (loginGone) {
      return t("tiktokPersonal.qr.expired")
    }
    switch (login?.status) {
      case "expired":
        return t("tiktokPersonal.qr.expired")
      case "cancelled":
        return t("tiktokPersonal.qr.cancelled")
      case "failed":
        return t(ERROR_KEYS[login.errorCode ?? "unknown"])
      default:
        return null
    }
  })()

  const verifyLogin =
    login?.status === "verify" && login.verify
      ? { ...login, verify: login.verify }
      : null

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("tiktokPersonal.qr.title")}</DialogTitle>
          <DialogDescription>
            {step === "proxy"
              ? t("tiktokPersonal.qr.proxyStepDescription")
              : t("tiktokPersonal.qr.description")}
          </DialogDescription>
        </DialogHeader>

        {step === "proxy" && (
          <div className="flex min-w-0 flex-col gap-3">
            {proxyList.input}
            <div className="flex items-start gap-2 rounded-md border p-3">
              <Checkbox
                checked={phoneUsesProxy}
                className="mt-0.5"
                id={phoneConfirmId}
                onCheckedChange={(checked) =>
                  setPhoneUsesProxy(checked === true)
                }
              />
              <div className="flex flex-col gap-1">
                <label
                  className="cursor-pointer font-medium text-sm leading-snug"
                  htmlFor={phoneConfirmId}
                >
                  {t("tiktokPersonal.qr.phoneProxyConfirm")}
                </label>
                <p className="text-muted-foreground text-xs">
                  {t("tiktokPersonal.qr.phoneProxyHint")}
                </p>
              </div>
            </div>
            <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
              <AlertDescription className="text-xs">
                {t("tiktokPersonal.qr.proxyWhy")}
              </AlertDescription>
            </Alert>
          </div>
        )}
        {step !== "proxy" && verifyLogin && (
          <TiktokPersonalQrVerify
            login={verifyLogin}
            secondsLeft={secondsLeft}
            workspaceId={workspaceId}
          />
        )}
        {step !== "proxy" && !verifyLogin && (
          <div className="flex flex-col items-center gap-3">
            {/* The QR needs a white box in both themes, so its text gets fixed
              dark colours: the theme's own are pale in dark mode. */}
            <div className="flex size-56 items-center justify-center rounded-md border bg-white p-2 text-neutral-900">
              {login?.status === "qr" && login.qrImage ? (
                // biome-ignore lint/performance/noImgElement: a data URL, nothing for next/image to optimize
                <img
                  alt={t("tiktokPersonal.qr.imageAlt")}
                  className="size-full"
                  height={208}
                  src={`data:image/png;base64,${login.qrImage}`}
                  width={208}
                />
              ) : (
                <QrPlaceholder
                  finishedMessage={finishedMessage}
                  status={login?.status}
                />
              )}
            </div>

            {login?.status === "qr" && secondsLeft !== null && (
              <p className="text-muted-foreground text-sm">
                {t("tiktokPersonal.qr.expiresIn", { seconds: secondsLeft })}
              </p>
            )}
            {login?.status === "scanned" && secondsLeft !== null && (
              <p className="text-center text-muted-foreground text-sm">
                {t("tiktokPersonal.qr.confirmWithin", { seconds: secondsLeft })}
              </p>
            )}

            <ol className="list-decimal space-y-1 ps-5 text-sm">
              <li>{t("tiktokPersonal.qr.step1")}</li>
              <li>{t("tiktokPersonal.qr.step2")}</li>
              <li>{t("tiktokPersonal.qr.step3")}</li>
            </ol>

            <Alert className="border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
              <AlertDescription>
                <ul className="list-disc space-y-1 ps-4 text-xs">
                  <li>{t("tiktokPersonal.qr.noteReplyOnly")}</li>
                  <li>{t("tiktokPersonal.qr.noteContent")}</li>
                  <li>{t("tiktokPersonal.qr.noteRisk")}</li>
                </ul>
              </AlertDescription>
            </Alert>
          </div>
        )}

        <DialogFooter className="gap-2">
          {step === "proxy" ? (
            <>
              {CAN_SKIP_PROXIES && (
                <Button
                  className="sm:me-auto"
                  onClick={continueWithoutProxies}
                  variant="ghost"
                >
                  {t("tiktokPersonal.qr.skipProxies")}
                </Button>
              )}
              <Button
                disabled={
                  proxyList.testing || !proxyList.testedOk || !phoneUsesProxy
                }
                onClick={continueWithProxies}
                title={continueBlockedReason ?? undefined}
              >
                {t("tiktokPersonal.qr.continue")}
              </Button>
            </>
          ) : (
            <>
              {!usesStoredProxies && (
                <Button
                  className="sm:me-auto"
                  disabled={start.isPending}
                  onClick={changeProxies}
                  variant="ghost"
                >
                  {t("tiktokPersonal.qr.changeProxies")}
                </Button>
              )}
              <Button
                disabled={start.isPending || !(loginEnded || start.isError)}
                onClick={startLogin}
                variant="secondary"
              >
                {start.isPending ? (
                  <Loader2Icon className="animate-spin" />
                ) : (
                  <RefreshCwIcon />
                )}
                {t("tiktokPersonal.qr.newCode")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function QrPlaceholder({
  status,
  finishedMessage,
}: {
  status: TiktokPersonalQrLoginResource["status"] | undefined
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
        {t("tiktokPersonal.qr.scanned")}
      </div>
    )
  }
  return (
    <div className="flex flex-col items-center gap-2 text-neutral-500 text-sm">
      <Loader2Icon className="animate-spin" />
      {t("tiktokPersonal.qr.preparing")}
    </div>
  )
}
