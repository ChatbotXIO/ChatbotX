"use client"

import type { LicenseOverview } from "@chatbotx.io/business/license/deployment"
import type { LicensePack } from "@chatbotx.io/business/license/schema"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Progress } from "@chatbotx.io/ui/components/ui/progress"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { Loader2Icon, XIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import {
  activateLicenseWithCodeAction,
  checkLicenseUpdateAction,
  exportLicenseUsageAction,
  listLicensePacksAction,
  pasteLicenseTokenAction,
  redeemLicenseCodeAction,
  startLicenseTopUpAction,
} from "./license-actions.action"

const HEALTH_VARIANT = {
  ok: "secondary",
  warn: "outline",
  blocked: "destructive",
  unlimited: "secondary",
} as const

/** One error toast for every action's server error. */
const showServerError = ({ error }: { error: { serverError?: string } }) => {
  if (error.serverError) {
    toast.error(error.serverError)
  }
}

/** The vendor's own error code when it sent one, else the failure reason. */
const failureReason = (
  data: { status: string; reason?: string; detail?: string } | undefined,
): string =>
  data?.status === "failed"
    ? (data.detail ?? data.reason ?? "unknown")
    : "unknown"

/** Refusals with their own message; anything else shows its code. */
const ACTIVATION_ERRORS = [
  "already_activated",
  "invalid_token",
  "not_enterprise",
  "not_found",
  "void",
  "already_redeemed",
  "not_a_tier_code",
  "no_tier_configured",
  "below_minimum_tier",
  "rate_limited",
] as const

/** Most codes one activation may carry (the vendor refuses more). */
const MAX_ACTIVATION_CODES = 20

/** The detail a vendor refusal of a batch activation carries. */
interface ActivationRefusal {
  failures?: { code: string; reason: string }[]
  have?: number
  minimum?: number
}

/** "Activate with code": the only way in for a deployment with no license. */
function ActivateLicenseCard() {
  const t = useTranslations()
  const router = useRouter()
  const [code, setCode] = useState("")
  const [codes, setCodes] = useState<string[]>([])
  const [duplicate, setDuplicate] = useState(false)
  const [refusal, setRefusal] = useState<ActivationRefusal | null>(null)

  const addCode = () => {
    const trimmed = code.trim()
    if (trimmed.length < 4 || codes.length >= MAX_ACTIVATION_CODES) {
      return
    }
    if (codes.some((c) => c.toLowerCase() === trimmed.toLowerCase())) {
      setDuplicate(true)
      return
    }
    setDuplicate(false)
    setCodes((current) => [...current, trimmed])
    setCode("")
    setRefusal(null)
  }

  const { execute: activate, isPending } = useAction(
    activateLicenseWithCodeAction,
    {
      onSuccess: ({ data }) => {
        if (data?.status === "activated") {
          toast.success(t("platformAdmin.license.activate.success"))
          router.refresh()
          return
        }
        const reason =
          data?.status === "rejected" ? data.reason : failureReason(data)
        setRefusal(data?.status === "failed" ? data : null)
        if (
          reason === "below_minimum_tier" &&
          data?.status === "failed" &&
          data.minimum !== undefined
        ) {
          toast.error(
            t("platformAdmin.license.activate.errors.below_minimum_tier", {
              minimum: data.minimum,
              have: data.have ?? codes.length,
            }),
          )
          return
        }
        const known = ACTIVATION_ERRORS.find((error) => error === reason)
        toast.error(
          known
            ? t(`platformAdmin.license.activate.errors.${known}`)
            : t("platformAdmin.license.activate.failed", { reason }),
        )
      },
      onError: showServerError,
    },
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("platformAdmin.license.activate.title")}</CardTitle>
        <CardDescription>
          {t("platformAdmin.license.activate.description")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            activate({ codes })
          }}
        >
          <div className="flex flex-wrap gap-2">
            <Input
              aria-label={t("platformAdmin.license.activate.placeholder")}
              className="max-w-xs"
              onChange={(event) => {
                setCode(event.target.value)
                setDuplicate(false)
              }}
              onKeyDown={(event) => {
                // Enter adds the code; the Activate button submits.
                if (event.key === "Enter") {
                  event.preventDefault()
                  addCode()
                }
              }}
              placeholder={t("platformAdmin.license.activate.placeholder")}
              value={code}
            />
            <Button
              disabled={
                isPending ||
                code.trim().length < 4 ||
                codes.length >= MAX_ACTIVATION_CODES
              }
              onClick={addCode}
              type="button"
              variant="outline"
            >
              {t("platformAdmin.license.activate.addCode")}
            </Button>
          </div>
          {duplicate && (
            <p className="text-destructive text-xs">
              {t("platformAdmin.license.activate.duplicateCode")}
            </p>
          )}
          {codes.length > 0 && (
            <ul className="space-y-1 text-sm">
              {codes.map((item) => {
                const failed = refusal?.failures?.find(
                  (f) => f.code === item.toLowerCase(),
                )
                return (
                  <li className="flex items-center gap-2" key={item}>
                    <span className="font-mono text-xs">{item}</span>
                    {failed && (
                      <span className="text-destructive text-xs">
                        {(ACTIVATION_ERRORS as readonly string[]).includes(
                          failed.reason,
                        )
                          ? t(
                              `platformAdmin.license.activate.errors.${failed.reason as (typeof ACTIVATION_ERRORS)[number]}`,
                            )
                          : failed.reason}
                      </span>
                    )}
                    <Button
                      aria-label={t(
                        "platformAdmin.license.activate.removeCode",
                      )}
                      disabled={isPending}
                      onClick={() => {
                        setCodes((current) => current.filter((c) => c !== item))
                        setRefusal(null)
                      }}
                      size="icon"
                      type="button"
                      variant="ghost"
                    >
                      <XIcon className="size-4" />
                    </Button>
                  </li>
                )
              })}
            </ul>
          )}
          <p className="text-muted-foreground text-xs">
            {refusal?.minimum === undefined
              ? t("platformAdmin.license.activate.codesAdded", {
                  count: codes.length,
                })
              : t("platformAdmin.license.activate.progress", {
                  count: codes.length,
                  minimum: refusal.minimum,
                })}
          </p>
          <Button disabled={isPending || codes.length === 0} type="submit">
            {isPending && <Loader2Icon className="animate-spin" />}
            {t("platformAdmin.license.activate.button")}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}

export function LicensePanel({ overview }: { overview: LicenseOverview }) {
  const t = useTranslations()
  const format = useFormatter()
  const formatDate = (iso: string | null) =>
    iso ? format.dateTime(new Date(iso), { dateStyle: "medium" }) : "—"
  const formatPrice = (cents: number, currency: string | null) =>
    currency
      ? format.number(cents / 100, { style: "currency", currency })
      : format.number(cents / 100, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })
  const [token, setToken] = useState("")
  const [code, setCode] = useState("")
  const [packs, setPacks] = useState<LicensePack[]>([])
  const { license, limits, lastRefresh, installationId, online } = overview
  // No readable license (never activated / unreadable): nothing is licensed
  // yet, so show 0 / 0 instead of a misleading "Unlimited".
  const noLicense = license.state === "missing" || license.state === "invalid"

  const { execute: check, isPending: isChecking } = useAction(
    checkLicenseUpdateAction,
    {
      onSuccess: ({ data }) => {
        if (data?.status === "failed") {
          toast.error(
            data.reason === "superseded"
              ? t("platformAdmin.license.refreshSuperseded")
              : t("platformAdmin.license.refreshFailed", {
                  reason: data.reason,
                }),
          )
          return
        }
        toast.success(
          t("platformAdmin.license.refreshOutcome", {
            outcome: data?.status ?? "unknown",
          }),
        )
      },
      onError: showServerError,
    },
  )

  const { execute: paste, isPending: isPasting } = useAction(
    pasteLicenseTokenAction,
    {
      onSuccess: ({ data }) => {
        if (data?.status === "stored") {
          toast.success(t("platformAdmin.license.pasteStored"))
          setToken("")
          return
        }
        toast.error(
          t(`platformAdmin.license.pasteRejected.${data?.reason ?? "invalid"}`),
        )
      },
      onError: showServerError,
    },
  )

  const { execute: redeem, isPending: isRedeeming } = useAction(
    redeemLicenseCodeAction,
    {
      onSuccess: ({ data }) => {
        if (data?.status === "redeemed") {
          // The vendor used the code: clear it either way.
          setCode("")
          if (data.stored === false) {
            toast.warning(t("platformAdmin.license.redeemedNotStored"))
            return
          }
          toast.success(t("platformAdmin.license.redeemed"))
          return
        }
        toast.error(
          t("platformAdmin.license.redeemFailed", {
            reason: failureReason(data),
          }),
        )
      },
      onError: showServerError,
    },
  )

  const { execute: loadPacks, isPending: isLoadingPacks } = useAction(
    listLicensePacksAction,
    {
      onSuccess: ({ data }) => {
        if (data?.status === "ok") {
          setPacks(data.data.packs)
          if (data.data.packs.length === 0) {
            toast.info(t("platformAdmin.license.noPacks"))
          }
          return
        }
        toast.error(
          t("platformAdmin.license.buyFailed", {
            reason: failureReason(data),
          }),
        )
      },
      onError: showServerError,
    },
  )

  const { execute: buyPack, isPending: isBuying } = useAction(
    startLicenseTopUpAction,
    {
      onSuccess: ({ data }) => {
        if (data?.status === "ok") {
          window.location.assign(data.data.url)
          return
        }
        toast.error(
          t("platformAdmin.license.buyFailed", {
            reason: failureReason(data),
          }),
        )
      },
      onError: showServerError,
    },
  )

  const { execute: exportUsage, isPending: isExporting } = useAction(
    exportLicenseUsageAction,
    {
      onSuccess: ({ data }) => {
        const blob = new Blob([JSON.stringify(data, null, 2)], {
          type: "application/json",
        })
        const url = URL.createObjectURL(blob)
        const link = document.createElement("a")
        link.href = url
        link.download = "license-usage.json"
        link.click()
        URL.revokeObjectURL(url)
      },
      onError: showServerError,
    },
  )

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>{t("platformAdmin.license.statusTitle")}</CardTitle>
          <CardDescription>{license.customerName ?? "—"}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-2 text-sm sm:grid-cols-2">
          <div>
            {t("platformAdmin.license.state")}:{" "}
            <Badge>{t(`platformAdmin.license.states.${license.state}`)}</Badge>
          </div>
          <div>
            {t("platformAdmin.license.contractEnd")}:{" "}
            {formatDate(license.licenseEndsAt)}
          </div>
          <div>
            {t("platformAdmin.license.tokenExpiry")}:{" "}
            {formatDate(license.expiresAt)}
          </div>
          <div>
            {t("platformAdmin.license.delivery")}:{" "}
            {license.delivery
              ? t(`platformAdmin.license.deliveryModes.${license.delivery}`)
              : "—"}
          </div>
          <div>
            {t("platformAdmin.license.lastRefresh")}:{" "}
            {lastRefresh
              ? `${format.dateTime(new Date(lastRefresh.at), { dateStyle: "medium", timeStyle: "short" })} (${lastRefresh.outcome})`
              : t("platformAdmin.license.never")}
          </div>
          {lastRefresh?.outcome === "failed:superseded" && (
            <div className="text-destructive">
              {t("platformAdmin.license.superseded")}
            </div>
          )}
          <div className="break-all">
            {t("platformAdmin.license.installationId")}: {installationId ?? "—"}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("platformAdmin.license.usageTitle")}</CardTitle>
          <CardDescription>
            {t("platformAdmin.license.usageDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {limits
            .filter((row) => row.metric !== "monthlyBotMessages")
            .map((row) => (
              <div className="space-y-1" key={row.key}>
                <div className="flex items-center justify-between text-sm">
                  <span>
                    {t(`platformAdmin.license.metrics.${row.metric}`)}
                  </span>
                  <span className="flex items-center gap-2">
                    {noLicense ? 0 : row.used} /{" "}
                    {noLicense ? 0 : (row.limit ?? "∞")}
                    {!noLicense && (
                      <Badge variant={HEALTH_VARIANT[row.health]}>
                        {t(`platformAdmin.license.health.${row.health}`)}
                      </Badge>
                    )}
                  </span>
                </div>
                {!row.enforced && row.limit !== null && (
                  <p className="text-muted-foreground text-xs">
                    {t("platformAdmin.license.notEnforced")}
                  </p>
                )}
                {!noLicense && row.limit !== null && (
                  <Progress
                    value={Math.min(100, (row.used / row.limit) * 100)}
                  />
                )}
              </div>
            ))}
        </CardContent>
      </Card>

      {/* The manage actions all need a license to act on. */}
      {license.state === "missing" && online ? (
        <ActivateLicenseCard />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>{t("platformAdmin.license.manageTitle")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap gap-2">
              {online && (
                <Button disabled={isChecking} onClick={() => check()}>
                  {isChecking && <Loader2Icon className="animate-spin" />}
                  {t("platformAdmin.license.checkUpdate")}
                </Button>
              )}
              <Button
                disabled={isExporting}
                onClick={() => exportUsage()}
                variant="outline"
              >
                {t("platformAdmin.license.exportUsage")}
              </Button>
            </div>

            {online && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  <Input
                    className="max-w-xs"
                    onChange={(event) => setCode(event.target.value)}
                    placeholder={t("platformAdmin.license.redeemPlaceholder")}
                    value={code}
                  />
                  <Button
                    disabled={isRedeeming || code.trim().length < 4}
                    onClick={() => redeem({ code })}
                  >
                    {isRedeeming && <Loader2Icon className="animate-spin" />}
                    {t("platformAdmin.license.redeemButton")}
                  </Button>
                  <Button
                    disabled={isLoadingPacks}
                    onClick={() => loadPacks()}
                    variant="outline"
                  >
                    {isLoadingPacks && <Loader2Icon className="animate-spin" />}
                    {t("platformAdmin.license.buyMore")}
                  </Button>
                </div>
                {packs.length > 0 && (
                  <ul className="space-y-1 text-sm">
                    {packs.map((pack) => (
                      <li className="flex items-center gap-2" key={pack.id}>
                        <span>
                          {pack.name}
                          {pack.unitAmountCents !== null &&
                            ` — ${formatPrice(pack.unitAmountCents, pack.currency)}`}
                        </span>
                        <Button
                          disabled={isBuying}
                          onClick={() =>
                            buyPack({
                              packId: pack.id,
                              returnUrl: window.location.href,
                            })
                          }
                          size="sm"
                        >
                          {t("platformAdmin.license.buyPack")}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="space-y-2">
              <p className="text-muted-foreground text-sm">
                {t("platformAdmin.license.pasteDescription")}
              </p>
              <Textarea
                onChange={(event) => setToken(event.target.value)}
                placeholder={t("platformAdmin.license.pastePlaceholder")}
                rows={4}
                value={token}
              />
              <Button
                disabled={isPasting || token.trim().length === 0}
                onClick={() => paste({ token })}
              >
                {isPasting && <Loader2Icon className="animate-spin" />}
                {t("platformAdmin.license.pasteButton")}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
