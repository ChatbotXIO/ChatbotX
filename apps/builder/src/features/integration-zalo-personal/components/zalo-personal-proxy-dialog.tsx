"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useMutation } from "@tanstack/react-query"
import {
  CheckCircle2Icon,
  Loader2Icon,
  RefreshCwIcon,
  XCircleIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import {
  ZALO_PERSONAL_MAX_PROXIES,
  ZALO_PERSONAL_PROXY_RETRY_OPTIONS,
} from "../schema/request"
import type {
  ZaloPersonalAccountResource,
  ZaloPersonalProxyTestOutcomeResource,
} from "../schema/resource"
import { useInvalidateZaloPersonal } from "./use-invalidate-zalo-personal"
import {
  canReconnectZaloPersonal,
  useReconnectZaloPersonal,
} from "./use-reconnect-zalo-personal"

type FailureReason = NonNullable<ZaloPersonalProxyTestOutcomeResource["reason"]>
type RetryMinutes = (typeof ZALO_PERSONAL_PROXY_RETRY_OPTIONS)[number]

const REASON_KEYS = {
  invalidUrl: "zaloPersonal.proxy.reasons.invalidUrl",
  blocked: "zaloPersonal.proxy.reasons.blocked",
  unreachable: "zaloPersonal.proxy.reasons.unreachable",
  authFailed: "zaloPersonal.proxy.reasons.authFailed",
  rejected: "zaloPersonal.proxy.reasons.rejected",
  zaloUnreachable: "zaloPersonal.proxy.reasons.zaloUnreachable",
  timeout: "zaloPersonal.proxy.reasons.timeout",
} as const satisfies Record<FailureReason, string>

/** Reasons the server refuses to store a line at all, even as a spare. */
const REFUSED_REASONS: ReadonlySet<FailureReason> = new Set([
  "invalidUrl",
  "blocked",
])

const RETRY_OFF = "off"

/** `host:port` of a proxy, as the list and the dialog show it. */
export const formatZaloProxyAddress = (
  proxy: NonNullable<ZaloPersonalAccountResource["proxy"]>,
): string =>
  proxy.host.includes(":")
    ? `[${proxy.host}]:${proxy.port}`
    : `${proxy.host}:${proxy.port}`

/** The typed proxies, one per line, blank lines dropped. */
const toProxyLines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

/**
 * Sets, changes or removes a personal Zalo channel's proxies (one per line,
 * in order of preference), how often dead proxies are retried, and resumes a
 * stopped channel. Proxies are saved only after a test of exactly what is
 * typed found at least one working. The typed URLs hold passwords: they stay
 * in this dialog's state and are cleared when the dialog closes.
 */
export function ZaloPersonalProxyDialog({
  workspaceId,
  account,
  open,
  onOpenChange,
  onSaved,
  onNeedsRescan,
}: {
  workspaceId: string
  account: ZaloPersonalAccountResource
  open: boolean
  onOpenChange: (open: boolean) => void
  /** After proxies were saved and the login works through them. */
  onSaved?: (account: ZaloPersonalAccountResource) => void
  /** Zalo signed the account out after the address changed: a QR scan is due. */
  onNeedsRescan?: () => void
}) {
  const t = useTranslations()
  const inputId = useId()
  const retryId = useId()
  const invalidateAccounts = useInvalidateZaloPersonal()
  const [proxyText, setProxyText] = useState("")
  const [result, setResult] = useState<{
    key: string
    outcomes: ZaloPersonalProxyTestOutcomeResource[]
  } | null>(null)

  const close = () => {
    setProxyText("")
    setResult(null)
    onOpenChange(false)
  }

  const lines = toProxyLines(proxyText)
  const linesKey = lines.join("\n")
  const tooMany = lines.length > ZALO_PERSONAL_MAX_PROXIES

  const test = useMutation(
    orpc.zaloPersonalAPI.testProxy.mutationOptions({
      onSuccess: (outcome, input) =>
        setResult({
          key: (input.proxyUrls ?? []).join("\n"),
          outcomes: outcome.results,
        }),
      onError: (error) =>
        toast.error(error.message || t("zaloPersonal.errors.generic")),
    }),
  )

  const save = useMutation(
    orpc.zaloPersonalAPI.setProxy.mutationOptions({
      onSuccess: (next, input) => {
        invalidateAccounts()
        const removed = input.proxyUrls === null
        toast.success(
          t(
            removed ? "zaloPersonal.proxy.removed" : "zaloPersonal.proxy.saved",
          ),
        )
        close()
        if (!removed) {
          onSaved?.(next)
        }
      },
      onError: (error) => {
        if ("code" in error && error.code === "zaloPersonalSessionExpired") {
          invalidateAccounts()
          toast.error(t("zaloPersonal.proxy.needsRescan"))
          close()
          onNeedsRescan?.()
          return
        }
        toast.error(error.message || t("zaloPersonal.errors.generic"))
      },
    }),
  )

  const retry = useMutation(
    orpc.zaloPersonalAPI.setProxyRetry.mutationOptions({
      onSuccess: () => {
        invalidateAccounts()
        toast.success(t("zaloPersonal.proxy.retrySaved"))
      },
      onError: (error) =>
        toast.error(error.message || t("zaloPersonal.errors.generic")),
    }),
  )

  const reconnect = useReconnectZaloPersonal({
    workspaceId,
    account,
    onScanAgain: () => {
      close()
      onNeedsRescan?.()
    },
    onReconnected: close,
  })

  const outcomes = result && result.key === linesKey ? result.outcomes : null
  const testedOk =
    outcomes?.some((item) => item.ok) &&
    !outcomes.some((item) => item.reason && REFUSED_REASONS.has(item.reason))
  const busy =
    test.isPending || save.isPending || retry.isPending || reconnect.isPending

  return (
    <Dialog
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      open={open}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("zaloPersonal.proxy.title")}</DialogTitle>
          <DialogDescription>
            {t("zaloPersonal.proxy.listDescription")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-w-0 flex-col gap-4 text-sm">
          <SavedProxies account={account} />

          <div className="flex flex-col gap-2">
            <Label htmlFor={inputId}>{t("zaloPersonal.proxy.listLabel")}</Label>
            <Textarea
              autoComplete="off"
              // Fixed size, one proxy per visual line: a long address scrolls
              // sideways instead of widening the dialog or looking like two.
              className="field-sizing-fixed h-28 min-w-0 overflow-x-auto whitespace-pre font-mono text-xs"
              id={inputId}
              onChange={(event) => setProxyText(event.target.value)}
              placeholder={t("zaloPersonal.proxy.listPlaceholder")}
              spellCheck={false}
              value={proxyText}
              wrap="off"
            />
            <p className="text-muted-foreground text-xs">
              {tooMany
                ? t("zaloPersonal.proxy.tooMany", {
                    max: ZALO_PERSONAL_MAX_PROXIES,
                  })
                : t("zaloPersonal.proxy.listHint")}
            </p>
            <div>
              <Button
                disabled={busy || lines.length === 0 || tooMany}
                onClick={() => test.mutate({ workspaceId, proxyUrls: lines })}
                size="sm"
                variant="secondary"
              >
                {test.isPending && <Loader2Icon className="animate-spin" />}
                {t("zaloPersonal.proxy.test")}
              </Button>
            </div>
          </div>

          {outcomes && <TestOutcomes outcomes={outcomes} />}

          <div className="flex flex-col gap-2">
            <Label htmlFor={retryId}>
              {t("zaloPersonal.proxy.retryLabel")}
            </Label>
            <Select
              disabled={busy}
              onValueChange={(value) =>
                retry.mutate({
                  workspaceId,
                  id: account.id,
                  retryAfterMinutes:
                    value === RETRY_OFF
                      ? null
                      : (Number(value) as RetryMinutes),
                })
              }
              value={
                account.proxyRetryMinutes === null
                  ? RETRY_OFF
                  : String(account.proxyRetryMinutes)
              }
            >
              <SelectTrigger className="w-56" id={retryId}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={RETRY_OFF}>
                  {t("zaloPersonal.proxy.retryOff")}
                </SelectItem>
                {ZALO_PERSONAL_PROXY_RETRY_OPTIONS.map((minutes) => (
                  <SelectItem key={minutes} value={String(minutes)}>
                    {t("zaloPersonal.proxy.retryEvery", { minutes })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-muted-foreground text-xs">
              {t("zaloPersonal.proxy.retryHint")}
            </p>
          </div>

          {account.lastError === "proxy_unreachable" && (
            <Alert variant="destructive">
              <AlertDescription>
                {t("zaloPersonal.lastError.proxyUnreachable")}
              </AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter className="gap-2">
          {account.proxies.length > 0 && (
            <Button
              className="sm:me-auto"
              disabled={busy}
              onClick={() =>
                save.mutate({ workspaceId, id: account.id, proxyUrls: null })
              }
              variant="ghost"
            >
              {t("zaloPersonal.proxy.remove")}
            </Button>
          )}
          {canReconnectZaloPersonal(account) && (
            <Button
              disabled={busy}
              onClick={reconnect.reconnect}
              variant="outline"
            >
              {reconnect.isPending ? (
                <Loader2Icon className="animate-spin" />
              ) : (
                <RefreshCwIcon />
              )}
              {t("zaloPersonal.reconnect")}
            </Button>
          )}
          <Button
            disabled={busy || !testedOk}
            onClick={() =>
              save.mutate({ workspaceId, id: account.id, proxyUrls: lines })
            }
            title={testedOk ? undefined : t("zaloPersonal.proxy.testFirstList")}
          >
            {save.isPending && <Loader2Icon className="animate-spin" />}
            {t("zaloPersonal.proxy.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The stored proxies (`host:port` only), the one in use marked. */
function SavedProxies({ account }: { account: ZaloPersonalAccountResource }) {
  const t = useTranslations()
  if (account.proxies.length === 0) {
    return (
      <p className="text-muted-foreground">{t("zaloPersonal.proxy.none")}</p>
    )
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="text-muted-foreground">
        {t("zaloPersonal.proxy.savedList")}
      </p>
      <ol className="flex flex-col gap-1">
        {account.proxies.map((proxy, index) => {
          // The same host and port may appear twice (other credentials):
          // the line number tells them apart.
          const line = index + 1
          return (
            <li
              className="flex items-center gap-2 font-mono text-xs"
              key={`${proxy.host}:${proxy.port}:${line}`}
            >
              <span className="text-muted-foreground">{line}.</span>
              {formatZaloProxyAddress(proxy)}
              {proxy.active && (
                <Badge variant="secondary">
                  {t("zaloPersonal.proxy.inUse")}
                </Badge>
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function TestOutcomes({
  outcomes,
}: {
  outcomes: ZaloPersonalProxyTestOutcomeResource[]
}) {
  const t = useTranslations()
  return (
    <ul className="flex flex-col gap-1">
      {outcomes.map((outcome, index) => {
        const line = index + 1
        // Keyed by position: a line's text holds a password and the list
        // is replaced whole on every test.
        const key = `line-${line}`
        if (outcome.ok) {
          return (
            <li
              className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400"
              key={key}
            >
              <CheckCircle2Icon className="size-4 shrink-0" />
              {t("zaloPersonal.proxy.lineOk", {
                line,
                ms: outcome.latencyMs ?? 0,
              })}
            </li>
          )
        }
        return (
          <li className="flex items-center gap-2 text-destructive" key={key}>
            <XCircleIcon className="size-4 shrink-0" />
            {t("zaloPersonal.proxy.lineFailed", {
              line,
              reason: t(REASON_KEYS[outcome.reason ?? "unreachable"]),
            })}
          </li>
        )
      })}
    </ul>
  )
}
