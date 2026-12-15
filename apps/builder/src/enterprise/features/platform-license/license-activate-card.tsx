"use client"

import {
  activationCodeSchema,
  LICENSE_ACTIVATE_MAX_CODES,
  type LicenseActivateRefusal,
} from "@chatbotx.io/business/license/schema"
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
import { cn } from "@chatbotx.io/ui/lib/utils"
import { Loader2Icon, XIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { failureReason, showServerError } from "./license-action-helpers"
import { activateLicenseWithCodeAction } from "./license-actions.action"

/** Refusals with their own message; anything else shows its code. */
const ACTIVATION_ERRORS = [
  "already_activated",
  "not_enterprise",
  "not_found",
  "void",
  "already_redeemed",
  "not_a_tier_code",
  "no_tier_configured",
  "below_minimum_tier",
  "max_tier_reached",
  "license_revoked",
  "rate_limited",
] as const

type ActivationError = (typeof ACTIVATION_ERRORS)[number]

const isKnown = (reason: string): reason is ActivationError =>
  (ACTIVATION_ERRORS as readonly string[]).includes(reason)

/** "Activate with code": the only way in for a deployment with no license. */
export function ActivateLicenseCard() {
  const t = useTranslations()
  const router = useRouter()
  const [code, setCode] = useState("")
  const [codes, setCodes] = useState<string[]>([])
  const [duplicate, setDuplicate] = useState(false)
  const [refusal, setRefusal] = useState<LicenseActivateRefusal | null>(null)
  const [notStored, setNotStored] = useState<{
    licenseId: string
    reason: string
  } | null>(null)
  const parsedCode = activationCodeSchema.safeParse(code)
  const full = codes.length >= LICENSE_ACTIVATE_MAX_CODES

  /** The message for a refusal; `null` when this build has none for it. */
  const errorText = (reason: string): string | null =>
    isKnown(reason) && reason !== "below_minimum_tier"
      ? t(`platformAdmin.license.activate.errors.${reason}`)
      : null

  const addCode = () => {
    if (!parsedCode.success || full) {
      return
    }
    const trimmed = parsedCode.data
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
          if ("stored" in data) {
            // The codes are spent: keep the license id on screen.
            setCodes([])
            setRefusal(null)
            setNotStored(data)
            return
          }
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
        toast.error(
          errorText(reason) ??
            t("platformAdmin.license.activate.failed", { reason }),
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
            setNotStored(null)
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
              disabled={isPending || !parsedCode.success || full}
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
            <ul className="flex flex-wrap gap-2 text-sm">
              {codes.map((item) => {
                const failed = refusal?.failures?.find(
                  (f) => f.code === item.toLowerCase(),
                )
                return (
                  <li
                    className={cn(
                      "flex flex-col rounded-md border py-1 pr-1 pl-2",
                      failed && "border-destructive",
                    )}
                    key={item}
                  >
                    <span className="flex items-center gap-1">
                      <span className="font-mono text-xs">{item}</span>
                      <Button
                        aria-label={t(
                          "platformAdmin.license.activate.removeCode",
                        )}
                        className="size-5"
                        disabled={isPending}
                        onClick={() => {
                          setCodes((current) =>
                            current.filter((c) => c !== item),
                          )
                          setRefusal(null)
                        }}
                        size="icon"
                        type="button"
                        variant="ghost"
                      >
                        <XIcon className="size-3" />
                      </Button>
                    </span>
                    {failed && (
                      <span className="pr-1 text-destructive text-xs">
                        {errorText(failed.reason) ?? failed.reason}
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {refusal?.minimum === undefined ? (
            <p className="text-muted-foreground text-xs">
              {t("platformAdmin.license.activate.codesAdded", {
                count: codes.length,
              })}
            </p>
          ) : (
            <div className="space-y-1">
              <p className="text-muted-foreground text-xs">
                {t("platformAdmin.license.activate.progress", {
                  count: codes.length,
                  minimum: refusal.minimum,
                })}
              </p>
              <Progress
                value={Math.min(
                  100,
                  (codes.length / Math.max(1, refusal.minimum)) * 100,
                )}
              />
            </div>
          )}
          {notStored && (
            <p className="text-destructive text-sm" role="alert">
              {t("platformAdmin.license.activate.notStored", {
                licenseId: notStored.licenseId,
                reason: notStored.reason,
              })}
            </p>
          )}
          <Button disabled={isPending || codes.length === 0} type="submit">
            {isPending && <Loader2Icon className="animate-spin" />}
            {t("platformAdmin.license.activate.button")}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
