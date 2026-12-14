"use client"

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
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { Fragment, useId, useState } from "react"
import { toast } from "sonner"
import { failureReason, showServerError } from "./license-action-helpers"
import {
  checkLicenseUpdateAction,
  exportLicenseUsageAction,
  pasteLicenseTokenAction,
  redeemLicenseCodeAction,
} from "./license-actions.action"
import { useRefreshOutcomeText } from "./use-refresh-outcome-text"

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

  const { execute: check, isPending: isChecking } = useAction(
    checkLicenseUpdateAction,
    {
      onSuccess: ({ data }) => {
        const outcome =
          data?.status === "failed"
            ? `failed:${data.reason}`
            : (data?.status ?? "unknown")
        const text =
          data?.status === "skipped"
            ? refreshText(`skipped:${data.reason}`)
            : refreshText(outcome)
        if (data?.status === "failed") {
          toast.error(text)
          return
        }
        toast.success(text)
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
