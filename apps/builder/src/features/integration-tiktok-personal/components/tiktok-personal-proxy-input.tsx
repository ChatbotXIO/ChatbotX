"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { useMutation } from "@tanstack/react-query"
import { CheckCircle2Icon, Loader2Icon, XCircleIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { toast } from "sonner"
import { orpc } from "@/lib/orpc/query"
import { TIKTOK_PERSONAL_MAX_PROXIES } from "../schema/request"
import type {
  TiktokPersonalAccountResource,
  TiktokPersonalProxyTestOutcomeResource,
} from "../schema/resource"

type FailureReason = NonNullable<
  TiktokPersonalProxyTestOutcomeResource["reason"]
>

const REASON_KEYS = {
  invalidUrl: "tiktokPersonal.proxy.reasons.invalidUrl",
  blocked: "tiktokPersonal.proxy.reasons.blocked",
  unreachable: "tiktokPersonal.proxy.reasons.unreachable",
  authFailed: "tiktokPersonal.proxy.reasons.authFailed",
  rejected: "tiktokPersonal.proxy.reasons.rejected",
  tiktokUnreachable: "tiktokPersonal.proxy.reasons.tiktokUnreachable",
  timeout: "tiktokPersonal.proxy.reasons.timeout",
} as const satisfies Record<FailureReason, string>

/** Reasons the server refuses to use a line at all, even as a spare. */
const REFUSED_REASONS: ReadonlySet<FailureReason> = new Set([
  "invalidUrl",
  "blocked",
])

/** `host:port` of a proxy, as the list and the dialogs show it. */
export const formatTiktokProxyAddress = (
  proxy: NonNullable<TiktokPersonalAccountResource["proxy"]>,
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

export type TiktokProxyListState = {
  /** The typed proxies, in order. */
  lines: string[]
  /** A test of exactly these lines found one working and none refused. */
  testedOk: boolean
  testing: boolean
  reset: () => void
  input: React.ReactNode
}

/**
 * The proxy list box with its test: one proxy per line, in order of
 * preference. A list counts as usable only once a test of exactly what is
 * typed found at least one working. The typed URLs hold passwords: they stay
 * in this state, never in a URL or storage, and `reset` clears them.
 */
export function useTiktokProxyList({
  workspaceId,
  disabled,
}: {
  workspaceId: string
  disabled?: boolean
}): TiktokProxyListState {
  const t = useTranslations()
  const inputId = useId()
  const [proxyText, setProxyText] = useState("")
  const [result, setResult] = useState<{
    key: string
    outcomes: TiktokPersonalProxyTestOutcomeResource[]
  } | null>(null)

  const lines = toProxyLines(proxyText)
  const linesKey = lines.join("\n")
  const tooMany = lines.length > TIKTOK_PERSONAL_MAX_PROXIES

  const test = useMutation(
    orpc.tiktokPersonalAPI.testProxy.mutationOptions({
      onSuccess: (outcome, input) =>
        setResult({
          key: input.proxyUrls.join("\n"),
          outcomes: outcome.results,
        }),
      onError: (error) =>
        toast.error(error.message || t("tiktokPersonal.errors.generic")),
    }),
  )

  const outcomes = result && result.key === linesKey ? result.outcomes : null
  const testedOk = Boolean(
    outcomes?.some((item) => item.ok) &&
      !outcomes.some((item) => item.reason && REFUSED_REASONS.has(item.reason)),
  )

  const reset = () => {
    setProxyText("")
    setResult(null)
  }

  const input = (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      <Label htmlFor={inputId}>{t("tiktokPersonal.proxy.listLabel")}</Label>
      <Textarea
        autoComplete="off"
        // Fixed size, one proxy per visual line: a long address scrolls
        // sideways instead of widening the dialog or looking like two.
        className="field-sizing-fixed h-28 min-w-0 overflow-x-auto whitespace-pre font-mono text-xs"
        disabled={disabled}
        id={inputId}
        onChange={(event) => setProxyText(event.target.value)}
        placeholder={t("tiktokPersonal.proxy.listPlaceholder")}
        spellCheck={false}
        value={proxyText}
        wrap="off"
      />
      <p className="text-muted-foreground text-xs">
        {tooMany
          ? t("tiktokPersonal.proxy.tooMany", {
              max: TIKTOK_PERSONAL_MAX_PROXIES,
            })
          : t("tiktokPersonal.proxy.listHint")}
      </p>
      <div>
        <Button
          disabled={disabled || test.isPending || lines.length === 0 || tooMany}
          onClick={() => test.mutate({ workspaceId, proxyUrls: lines })}
          size="sm"
          variant="secondary"
        >
          {test.isPending && <Loader2Icon className="animate-spin" />}
          {t("tiktokPersonal.proxy.test")}
        </Button>
      </div>
      {outcomes && <TestOutcomes outcomes={outcomes} />}
    </div>
  )

  return { lines, testedOk, testing: test.isPending, reset, input }
}

/** The stored proxies (`host:port` only), the one in use marked. */
export function TiktokSavedProxies({
  account,
}: {
  account: TiktokPersonalAccountResource
}) {
  const t = useTranslations()
  if (account.proxies.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("tiktokPersonal.proxy.none")}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="text-muted-foreground">
        {t("tiktokPersonal.proxy.savedList")}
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
              {formatTiktokProxyAddress(proxy)}
              {proxy.active && (
                <Badge variant="secondary">
                  {t("tiktokPersonal.proxy.inUse")}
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
  outcomes: TiktokPersonalProxyTestOutcomeResource[]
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
              {t("tiktokPersonal.proxy.lineOk", {
                line,
                ms: outcome.latencyMs ?? 0,
              })}
            </li>
          )
        }
        return (
          <li className="flex items-center gap-2 text-destructive" key={key}>
            <XCircleIcon className="size-4 shrink-0" />
            {t("tiktokPersonal.proxy.lineFailed", {
              line,
              reason: t(REASON_KEYS[outcome.reason ?? "unreachable"]),
            })}
          </li>
        )
      })}
    </ul>
  )
}
