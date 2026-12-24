"use client"

import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  Loader2Icon,
  RefreshCwIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { type FormEvent, useId, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import type { TiktokPersonalQrLoginResource } from "../schema/resource"

type VerifyState = NonNullable<TiktokPersonalQrLoginResource["verify"]>
type MethodKind = VerifyState["methods"][number]["kind"]
type VerifyAction = "choose" | "submit" | "resend" | "back"

const CODE_KINDS: ReadonlySet<MethodKind> = new Set(["email", "sms"])

const ERROR_KEYS = {
  tooManyAttempts: "tiktokPersonal.qr.verify.errors.tooManyAttempts",
  rejected: "tiktokPersonal.qr.verify.errors.rejected",
  notSent: "tiktokPersonal.qr.verify.errors.notSent",
  timeout: "tiktokPersonal.qr.verify.errors.timeout",
  unsupported: "tiktokPersonal.qr.verify.errors.unsupported",
  pageChanged: "tiktokPersonal.qr.verify.errors.pageChanged",
} as const

const INPUT_LABEL_KEYS = {
  email: "tiktokPersonal.qr.verify.codeLabel",
  sms: "tiktokPersonal.qr.verify.codeLabel",
  totp: "tiktokPersonal.qr.verify.totpLabel",
  pin: "tiktokPersonal.qr.verify.pinLabel",
  password: "tiktokPersonal.qr.verify.passwordLabel",
  other: "tiktokPersonal.qr.verify.codeLabel",
} as const

const formatTimeLeft = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`

/**
 * TikTok's "verify it's really you" step of a QR login: TikTok found the
 * scan risky (a new device or address) and lets it in only after a code
 * sent to the owner's email or phone, or the password. The person picks a
 * method and types the answer here; the worker types it into TikTok's page.
 * Each step is sent once and the login is polled for its outcome.
 */
export function TiktokPersonalQrVerify({
  workspaceId,
  login,
  secondsLeft,
}: {
  workspaceId: string
  login: TiktokPersonalQrLoginResource & { verify: VerifyState }
  secondsLeft: number | null
}) {
  const t = useTranslations()
  const queryClient = useQueryClient()
  const inputId = useId()
  const [value, setValue] = useState("")
  const { verify } = login

  const loginQueryKey = orpc.tiktokPersonalAPI.getQrLogin.queryOptions({
    input: { workspaceId, id: login.id },
  }).queryKey
  const step = useMutation(
    orpc.tiktokPersonalAPI.verifyQrLogin.mutationOptions({
      onSuccess: (next) => queryClient.setQueryData(loginQueryKey, next),
      onError: (error) =>
        toast.error(error.message || t("tiktokPersonal.errors.generic")),
    }),
  )

  const busy = verify.pending || step.isPending
  const send = (
    action: VerifyAction,
    extra: { method?: number; value?: string } = {},
  ) => {
    step.mutate({ workspaceId, id: login.id, action, ...extra })
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const typed = value.trim()
    if (!typed || busy) {
      return
    }
    send("submit", { value: typed })
    // The value is not kept once sent.
    setValue("")
  }

  const current = verify.step
  const currentMethod = current
    ? verify.methods.find((method) => method.index === current.method)
    : undefined

  return (
    <div className="flex w-full min-w-0 flex-col gap-3">
      <div className="space-y-1">
        <p className="font-medium text-sm">
          {t("tiktokPersonal.qr.verify.title")}
        </p>
        <p className="text-muted-foreground text-xs">
          {t("tiktokPersonal.qr.verify.description")}
        </p>
        {secondsLeft !== null && (
          <p className="text-muted-foreground text-xs">
            {t("tiktokPersonal.qr.verify.timeLeft", {
              time: formatTimeLeft(secondsLeft),
            })}
          </p>
        )}
      </div>

      {verify.error && (
        <Alert variant="destructive">
          <AlertDescription className="text-xs">
            <p>{t(ERROR_KEYS[verify.error.reason])}</p>
            {verify.error.detail && (
              <p className="opacity-80">
                {t("tiktokPersonal.qr.verify.tiktokSays", {
                  message: verify.error.detail,
                })}
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}

      {current?.accepted && (
        <div className="flex items-center gap-2 text-sm">
          <Loader2Icon className="size-4 animate-spin" />
          {t("tiktokPersonal.qr.verify.accepted")}
        </div>
      )}
      {current && !current.accepted && (
        <form className="flex flex-col gap-3" onSubmit={submit}>
          {CODE_KINDS.has(current.kind) && (
            <p className="text-sm">
              {current.codeSent
                ? t("tiktokPersonal.qr.verify.codeSentTo", {
                    target: currentMethod?.hint ?? currentMethod?.label ?? "",
                  })
                : t("tiktokPersonal.qr.verify.codeNotSent")}
            </p>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={inputId}>{t(INPUT_LABEL_KEYS[current.kind])}</Label>
            <Input
              autoComplete={
                current.kind === "password" ? "off" : "one-time-code"
              }
              disabled={busy}
              id={inputId}
              inputMode={current.kind === "password" ? undefined : "numeric"}
              maxLength={128}
              onChange={(event) => setValue(event.target.value)}
              type={current.kind === "password" ? "password" : "text"}
              value={value}
            />
            {current.kind === "password" && (
              <p className="text-muted-foreground text-xs">
                {t("tiktokPersonal.qr.verify.passwordNote")}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              disabled={busy}
              onClick={() => send("back")}
              size="sm"
              type="button"
              variant="ghost"
            >
              <ArrowLeftIcon />
              {t("tiktokPersonal.qr.verify.back")}
            </Button>
            {CODE_KINDS.has(current.kind) && (
              <Button
                disabled={busy}
                onClick={() => send("resend")}
                size="sm"
                type="button"
                variant="outline"
              >
                <RefreshCwIcon />
                {t("tiktokPersonal.qr.verify.resend")}
              </Button>
            )}
            <Button
              className="ms-auto"
              disabled={busy || !value.trim()}
              size="sm"
              type="submit"
            >
              {busy && <Loader2Icon className="animate-spin" />}
              {t("tiktokPersonal.qr.verify.submit")}
            </Button>
          </div>
        </form>
      )}
      {!current && (
        <div className="flex flex-col gap-2">
          <p className="text-sm">
            {t("tiktokPersonal.qr.verify.chooseMethod")}
          </p>
          {verify.methods.map((method) => {
            const unsupported = method.kind === "other"
            return (
              <button
                className="flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-start text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
                disabled={busy || unsupported}
                key={method.index}
                onClick={() => send("choose", { method: method.index })}
                type="button"
              >
                <span className="min-w-0">
                  <span className="block font-medium">{method.label}</span>
                  {method.hint && (
                    <span className="block truncate text-muted-foreground text-xs">
                      {method.hint}
                    </span>
                  )}
                  {unsupported && (
                    <span className="block text-muted-foreground text-xs">
                      {t("tiktokPersonal.qr.verify.unsupportedMethod")}
                    </span>
                  )}
                </span>
                {busy ? (
                  <Loader2Icon className="size-4 shrink-0 animate-spin" />
                ) : (
                  <ChevronRightIcon className="size-4 shrink-0" />
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
