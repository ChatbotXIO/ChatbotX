"use client"

import type { LicensePack } from "@chatbotx.io/business/license/schema"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Separator } from "@chatbotx.io/ui/components/ui/separator"
import { Textarea } from "@chatbotx.io/ui/components/ui/textarea"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { Fragment, useId, useState } from "react"
import { toast } from "sonner"
import { failureReason, showServerError } from "./license-action-helpers"
import {
  checkLicenseUpdateAction,
  exportLicenseUsageAction,
  listLicensePacksAction,
  pasteLicenseTokenAction,
  redeemLicenseCodeAction,
  startLicenseTopUpAction,
} from "./license-actions.action"
import { useRefreshOutcomeText } from "./use-refresh-outcome-text"

/** Stored in whole units, not hundredths. Matches the list billing uses. */
const ZERO_DECIMAL_CURRENCIES = new Set(["VND", "JPY"])

function Section({
  children,
  description,
  title,
}: {
  children: React.ReactNode
  description: string
  title: string
}) {
  return (
    <section className="space-y-3">
      <div className="space-y-0.5">
        <h3 className="font-medium text-sm">{title}</h3>
        <p className="text-muted-foreground text-xs">{description}</p>
      </div>
      {children}
    </section>
  )
}

export function LicenseManageCard({ online }: { online: boolean }) {
  const t = useTranslations()
  const refreshText = useRefreshOutcomeText()
  const redeemId = useId()
  const [token, setToken] = useState("")
  const [code, setCode] = useState("")
  const [packs, setPacks] = useState<LicensePack[]>([])
  const format = useFormatter()

  const { execute: check, isPending: isChecking } = useAction(
    checkLicenseUpdateAction,
    {
      onSuccess: ({ data }) => {
        if (data?.status === "failed") {
          toast.error(refreshText(`failed:${data.reason}`))
          return
        }
        toast.success(
          refreshText(
            data?.status === "skipped"
              ? `skipped:${data.reason}`
              : (data?.status ?? "unknown"),
          ),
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

  const formatPrice = (cents: number, currency: string | null) =>
    currency
      ? format.number(
          ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase())
            ? cents
            : cents / 100,
          { style: "currency", currency },
        )
      : format.number(cents / 100, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })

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

  const canRedeem = !isRedeeming && code.trim().length >= 4

  const sections: { key: string; node: React.ReactNode }[] = []

  if (online) {
    sections.push({
      key: "update",
      node: (
        <Section
          description={t("platformAdmin.license.sections.update.description")}
          title={t("platformAdmin.license.sections.update.title")}
        >
          <Button disabled={isChecking} onClick={() => check()} type="button">
            {isChecking && <Loader2Icon className="animate-spin" />}
            {t("platformAdmin.license.checkUpdate")}
          </Button>
        </Section>
      ),
    })
    sections.push({
      key: "redeem",
      node: (
        <Section
          description={t("platformAdmin.license.sections.redeem.description")}
          title={t("platformAdmin.license.sections.redeem.title")}
        >
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (canRedeem) {
                redeem({ code })
              }
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor={redeemId}>
                {t("platformAdmin.license.redeemLabel")}
              </Label>
              <Input
                className="w-64 max-w-full"
                id={redeemId}
                onChange={(event) => setCode(event.target.value)}
                placeholder={t("platformAdmin.license.redeemPlaceholder")}
                value={code}
              />
            </div>
            <Button disabled={!canRedeem} type="submit">
              {isRedeeming && <Loader2Icon className="animate-spin" />}
              {t("platformAdmin.license.redeemButton")}
            </Button>
          </form>
        </Section>
      ),
    })
    sections.push({
      key: "buy",
      node: (
        <Section
          description={t("platformAdmin.license.sections.buy.description")}
          title={t("platformAdmin.license.sections.buy.title")}
        >
          <Button
            disabled={isLoadingPacks}
            onClick={() => loadPacks()}
            type="button"
            variant="outline"
          >
            {isLoadingPacks && <Loader2Icon className="animate-spin" />}
            {t("platformAdmin.license.buyMore")}
          </Button>
          {packs.length > 0 && (
            <ul className="space-y-1 text-sm">
              {packs.map((pack) => (
                <li className="flex items-center gap-2" key={pack.id}>
                  <span>
                    {pack.name}
                    {pack.unitAmountCents !== null &&
                      ` — ${formatPrice(pack.unitAmountCents, pack.currency)}`}
                  </span>
                  {pack.paymentMethod && (
                    <span className="text-muted-foreground">
                      {t("platformAdmin.license.payVia", {
                        method: pack.paymentMethod,
                      })}
                    </span>
                  )}
                  <Button
                    disabled={isBuying}
                    onClick={() =>
                      buyPack({
                        packId: pack.id,
                        returnUrl: window.location.href,
                      })
                    }
                    size="sm"
                    type="button"
                  >
                    {t("platformAdmin.license.buyPack")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Section>
      ),
    })
  } else {
    // Online deployments receive new tokens by refresh.
    sections.push({
      key: "token",
      node: (
        <Section
          description={t("platformAdmin.license.sections.token.description")}
          title={t("platformAdmin.license.sections.token.title")}
        >
          <Textarea
            aria-label={t("platformAdmin.license.pastePlaceholder")}
            onChange={(event) => setToken(event.target.value)}
            placeholder={t("platformAdmin.license.pastePlaceholder")}
            rows={4}
            value={token}
          />
          <Button
            disabled={isPasting || token.trim().length === 0}
            onClick={() => paste({ token })}
            type="button"
          >
            {isPasting && <Loader2Icon className="animate-spin" />}
            {t("platformAdmin.license.pasteButton")}
          </Button>
        </Section>
      ),
    })
  }

  sections.push({
    key: "export",
    node: (
      <Section
        description={t("platformAdmin.license.sections.export.description")}
        title={t("platformAdmin.license.sections.export.title")}
      >
        <Button
          disabled={isExporting}
          onClick={() => exportUsage()}
          type="button"
          variant="outline"
        >
          {t("platformAdmin.license.exportUsage")}
        </Button>
      </Section>
    ),
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("platformAdmin.license.manageTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {sections.map((section, index) => (
          <Fragment key={section.key}>
            {index > 0 && <Separator />}
            {section.node}
          </Fragment>
        ))}
      </CardContent>
    </Card>
  )
}
