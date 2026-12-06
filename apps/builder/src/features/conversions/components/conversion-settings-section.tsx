"use client"

import {
  type OrderEventDedup,
  orderEventDedupSchema,
} from "@chatbotx.io/database/partials"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useId, useState } from "react"
import { toast } from "sonner"
import { useWorkspaceId } from "@/hooks/routing"
import { updateConversionSettingsAction } from "../actions/settings"
import { useInvalidateSettings } from "../hooks/use-conversions"
import { useConversionSettings } from "../hooks/use-sources"
import { disabledReasonFor } from "../lib/access"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { SectionError } from "./section-error"

const CHOICES = orderEventDedupSchema.options

const choiceKey = {
  oncePerOrder: {
    title: "conversions.settings.oncePerOrder.title",
    help: "conversions.settings.oncePerOrder.help",
  },
  perSource: {
    title: "conversions.settings.perSource.title",
    help: "conversions.settings.perSource.help",
  },
} as const satisfies Record<OrderEventDedup, { title: string; help: string }>

/**
 * How the same order is reported to a destination: once, whichever way it is
 * sent, or once per way (Auto send, manual, import). The choice saves as soon as
 * it is made; it applies to what is sent from then on.
 */
export function ConversionSettingsSection() {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const invalidate = useInvalidateSettings()
  const reason = disabledReasonFor(access, "write")
  const name = useId()
  const settings = useConversionSettings()
  // The choice shows at once and goes back when the server refuses it.
  const [wanted, setWanted] = useState<OrderEventDedup | null>(null)
  const save = useAction(
    updateConversionSettingsAction.bind(null, workspaceId),
    {
      onSuccess: async () => {
        await invalidate()
        setWanted(null)
        toast.success(t("conversions.settings.saved"))
      },
      onError: () => {
        setWanted(null)
        toast.error(t("conversions.error.actionFailed"))
      },
    },
  )

  if (settings.isError) {
    return (
      <SectionError
        onRetry={() => settings.refetch()}
        title={t("conversions.settings.title")}
      />
    )
  }
  const current = wanted ?? settings.data?.orderEventDedup

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 className="font-semibold text-lg">
          {t("conversions.settings.title")}
        </h2>
        <p className="max-w-prose text-muted-foreground text-sm">
          {t("conversions.settings.description")}
        </p>
      </header>
      {settings.isPending ? <Skeleton className="h-32 w-full" /> : null}
      {current ? (
        <fieldset
          className="flex flex-col gap-2"
          disabled={reason !== null || save.isPending}
        >
          <legend className="sr-only">{t("conversions.settings.title")}</legend>
          {CHOICES.map((choice) => (
            <label
              className={cn(
                "flex cursor-pointer items-start gap-3 rounded-xl border bg-card p-4",
                current === choice && "border-primary bg-primary/5",
              )}
              key={choice}
            >
              <input
                checked={current === choice}
                className="mt-1"
                name={name}
                onChange={() => {
                  setWanted(choice)
                  save.execute({ orderEventDedup: choice })
                }}
                type="radio"
                value={choice}
              />
              <span className="flex flex-col gap-0.5">
                <span className="font-medium text-sm">
                  {t(choiceKey[choice].title)}
                </span>
                <span className="text-muted-foreground text-sm">
                  {t(choiceKey[choice].help)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <DisabledReasonHint reason={reason} />
    </section>
  )
}
