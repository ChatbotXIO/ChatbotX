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
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { useMutation } from "@tanstack/react-query"
import { CheckCircle2Icon, Loader2Icon, XCircleIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import type {
  ZaloPersonalAccountResource,
  ZaloPersonalProxyTestResource,
} from "../schema/resource"
import { useInvalidateZaloPersonal } from "./use-invalidate-zalo-personal"

type FailureReason = NonNullable<ZaloPersonalProxyTestResource["reason"]>

const REASON_KEYS = {
  invalidUrl: "zaloPersonal.proxy.reasons.invalidUrl",
  blocked: "zaloPersonal.proxy.reasons.blocked",
  unreachable: "zaloPersonal.proxy.reasons.unreachable",
  authFailed: "zaloPersonal.proxy.reasons.authFailed",
  rejected: "zaloPersonal.proxy.reasons.rejected",
  zaloUnreachable: "zaloPersonal.proxy.reasons.zaloUnreachable",
  timeout: "zaloPersonal.proxy.reasons.timeout",
} as const satisfies Record<FailureReason, string>

/** `host:port` of a proxy, as the list and the dialog show it. */
export const formatZaloProxyAddress = (
  proxy: NonNullable<ZaloPersonalAccountResource["proxy"]>,
): string =>
  proxy.host.includes(":")
    ? `[${proxy.host}]:${proxy.port}`
    : `${proxy.host}:${proxy.port}`

/**
 * Sets, changes or removes a personal Zalo channel's own proxy. A proxy is
 * saved only after a test of exactly what is typed passed; saving then checks
 * the stored login with Zalo through it. The typed URL holds a password: it
 * stays in this dialog's state and is cleared when the dialog closes.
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
  /** After a proxy was saved and the login works through it. */
  onSaved?: (account: ZaloPersonalAccountResource) => void
  /** Zalo signed the account out after the address changed: a QR scan is due. */
  onNeedsRescan?: () => void
}) {
  const t = useTranslations()
  const inputId = useId()
  const invalidateAccounts = useInvalidateZaloPersonal()
  const [proxyUrl, setProxyUrl] = useState("")
  const [result, setResult] = useState<{
    url: string
    outcome: ZaloPersonalProxyTestResource
  } | null>(null)

  const close = () => {
    setProxyUrl("")
    setResult(null)
    onOpenChange(false)
  }

  const test = useMutation(
    orpc.zaloPersonalAPI.testProxy.mutationOptions({
      onSuccess: (outcome, input) =>
        setResult({ url: input.proxyUrl, outcome }),
      onError: (error) =>
        toast.error(error.message || t("zaloPersonal.errors.generic")),
    }),
  )

  const save = useMutation(
    orpc.zaloPersonalAPI.setProxy.mutationOptions({
      onSuccess: (next, input) => {
        invalidateAccounts()
        toast.success(
          t(
            input.proxyUrl === null
              ? "zaloPersonal.proxy.removed"
              : "zaloPersonal.proxy.saved",
          ),
        )
        close()
        if (input.proxyUrl !== null) {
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

  const trimmed = proxyUrl.trim()
  const testedOk =
    result !== null && result.url === trimmed && result.outcome.ok
  const busy = test.isPending || save.isPending

  return (
    <Dialog
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      open={open}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("zaloPersonal.proxy.title")}</DialogTitle>
          <DialogDescription>
            {t("zaloPersonal.proxy.description")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 text-sm">
          <p className="text-muted-foreground">
            {account.proxy
              ? t("zaloPersonal.proxy.current", {
                  address: formatZaloProxyAddress(account.proxy),
                })
              : t("zaloPersonal.proxy.none")}
          </p>

          <div className="flex flex-col gap-2">
            <Label htmlFor={inputId}>{t("zaloPersonal.proxy.urlLabel")}</Label>
            <div className="flex gap-2">
              <Input
                autoComplete="off"
                id={inputId}
                onChange={(event) => setProxyUrl(event.target.value)}
                placeholder={t("zaloPersonal.proxy.urlPlaceholder")}
                spellCheck={false}
                value={proxyUrl}
              />
              <Button
                disabled={busy || trimmed.length === 0}
                onClick={() => test.mutate({ workspaceId, proxyUrl: trimmed })}
                variant="secondary"
              >
                {test.isPending && <Loader2Icon className="animate-spin" />}
                {t("zaloPersonal.proxy.test")}
              </Button>
            </div>
          </div>

          {result && result.url === trimmed && (
            <TestOutcome outcome={result.outcome} />
          )}

          {account.lastError === "proxy_unreachable" && (
            <Alert variant="destructive">
              <AlertDescription>
                {t("zaloPersonal.lastError.proxyUnreachable")}
              </AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter className="gap-2">
          {account.proxy && (
            <Button
              className="sm:me-auto"
              disabled={busy}
              onClick={() =>
                save.mutate({ workspaceId, id: account.id, proxyUrl: null })
              }
              variant="ghost"
            >
              {t("zaloPersonal.proxy.remove")}
            </Button>
          )}
          <Button
            disabled={busy || !testedOk}
            onClick={() =>
              save.mutate({ workspaceId, id: account.id, proxyUrl: trimmed })
            }
            title={testedOk ? undefined : t("zaloPersonal.proxy.testFirst")}
          >
            {save.isPending && <Loader2Icon className="animate-spin" />}
            {t("zaloPersonal.proxy.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function TestOutcome({ outcome }: { outcome: ZaloPersonalProxyTestResource }) {
  const t = useTranslations()
  if (outcome.ok) {
    return (
      <p className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
        <CheckCircle2Icon className="size-4 shrink-0" />
        {t("zaloPersonal.proxy.testOk", { ms: outcome.latencyMs ?? 0 })}
      </p>
    )
  }
  return (
    <p className="flex items-center gap-2 text-destructive">
      <XCircleIcon className="size-4 shrink-0" />
      {t(REASON_KEYS[outcome.reason ?? "unreachable"])}
    </p>
  )
}
