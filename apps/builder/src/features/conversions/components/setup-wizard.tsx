"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import {
  type ConversionSetupStepKey,
  conversionSetupStepKeySchema,
  isMetaSetup,
} from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  LockIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import {
  useConversionDestination,
  useInvalidateConversions,
} from "../hooks/use-conversions"
import {
  destinationKindOf,
  firstUnfinishedStep,
  setupStepLabelKey,
  stepDisplayStatus,
} from "../lib/destination-status"
import { destinationKindLabelKey } from "../lib/event-display"
import { isDestinationNotFound } from "../lib/event-errors"
import type { WhatsappConnectData } from "./destination-connect-button"
import { SectionError } from "./section-error"
import { ConnectStep } from "./wizard-connect-step"
import { RulesStep } from "./wizard-rules-step"
import { LiveStep, ReceivingStep } from "./wizard-status-steps"
import { TestStep } from "./wizard-test-step"

const STEP_KEYS = conversionSetupStepKeySchema.options

const stepIcon = {
  done: CheckIcon,
  actionNeeded: TriangleAlertIcon,
  blocked: LockIcon,
  waiting: ClockIcon,
  recommended: ClockIcon,
} as const satisfies Record<
  ReturnType<typeof stepDisplayStatus>,
  typeof CheckIcon
>

type SetupWizardProps = {
  destinationKey: string
  /** The step asked for by the link; null opens at the first unfinished one. */
  step: ConversionSetupStepKey | null
  whatsapp: WhatsappConnectData
  onStepChange: (step: ConversionSetupStepKey) => void
  onClose: () => void
}

function Stepper({
  destination,
  current,
  onSelect,
}: {
  destination: ConversionDestinationItem
  current: ConversionSetupStepKey
  onSelect: (step: ConversionSetupStepKey) => void
}) {
  const t = useTranslations()
  const steps = isMetaSetup(destination.setup) ? destination.setup.steps : []
  return (
    <ol className="grid grid-cols-1 gap-1.5 sm:grid-cols-5">
      {STEP_KEYS.map((key, index) => {
        const found = steps.find((step) => step.key === key)
        const status = found ? stepDisplayStatus(found) : "blocked"
        const Icon = stepIcon[status]
        return (
          <li className="min-w-0 flex-1" key={key}>
            <button
              aria-current={key === current ? "step" : undefined}
              className={cn(
                "flex h-full w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-start text-sm transition-colors hover:bg-muted",
                key === current && "border-primary bg-primary/5",
              )}
              onClick={() => onSelect(key)}
              type="button"
            >
              <span
                className={cn(
                  "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-xs",
                  status === "done" && "bg-emerald-500 text-white",
                  status === "actionNeeded" && "bg-amber-500 text-white",
                  status !== "done" &&
                    status !== "actionNeeded" &&
                    "bg-muted text-muted-foreground",
                )}
              >
                <Icon aria-hidden="true" className="size-3" />
              </span>
              <span className="min-w-0 break-words leading-tight">
                {index + 1}. {t(setupStepLabelKey[key])}
              </span>
            </button>
          </li>
        )
      })}
    </ol>
  )
}

/**
 * The five-step setup of one destination. Every step reads the same
 * server-derived state as the drawer and the table; closing midway loses
 * nothing, and it reopens at any step.
 */
export function SetupWizard({
  destinationKey,
  step,
  whatsapp,
  onStepChange,
  onClose,
}: SetupWizardProps) {
  const t = useTranslations()
  const query = useConversionDestination(destinationKey, onClose)
  const invalidate = useInvalidateConversions()
  const destination = query.data

  // A link to nothing closes itself (the page falls back to the plain list).
  if (isDestinationNotFound(query.error)) {
    return null
  }

  let body: ReactNode
  let current: ConversionSetupStepKey = step ?? "connect"
  if (query.isPending) {
    body = <Skeleton className="h-40 w-full" />
  } else if (query.isError || !destination) {
    body = (
      <SectionError
        onRetry={() => query.refetch()}
        title={t("conversions.wizard.title")}
      />
    )
  } else {
    current = step ?? firstUnfinishedStep(destination.setup)
    const stepStatus = isMetaSetup(destination.setup)
      ? destination.setup.steps.find((candidate) => candidate.key === current)
          ?.status
      : undefined
    const next = STEP_KEYS[STEP_KEYS.indexOf(current) + 1]
    const bodies = {
      connect: (
        <ConnectStep
          destination={destination}
          onChanged={invalidate}
          whatsapp={whatsapp}
        />
      ),
      whenToSend: (
        <RulesStep destination={destination} onChanged={invalidate} />
      ),
      testSend: (
        <TestStep
          destination={destination}
          onChanged={invalidate}
          onSkip={() => next && onStepChange(next)}
        />
      ),
      live: <LiveStep destination={destination} onChanged={invalidate} />,
      receiving: (
        <ReceivingStep destination={destination} onChanged={invalidate} />
      ),
    } as const satisfies Record<ConversionSetupStepKey, ReactNode>
    body = (
      <div className="flex flex-col gap-4">
        <Stepper
          current={current}
          destination={destination}
          onSelect={onStepChange}
        />
        <div className="flex flex-col gap-3 rounded-xl border p-4">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold">{t(setupStepLabelKey[current])}</h3>
            {current === "testSend" ? (
              <Badge variant="secondary">
                {t("conversions.wizard.recommended")}
              </Badge>
            ) : null}
          </div>
          {stepStatus === "blocked" && current !== "connect" ? (
            <p className="text-muted-foreground text-sm">
              {t("conversions.wizard.blocked")}
            </p>
          ) : (
            bodies[current]
          )}
        </div>
        {next ? (
          <div className="flex justify-end">
            <Button
              onClick={() => onStepChange(next)}
              type="button"
              variant="outline"
            >
              {t("actions.next")}
              <ChevronRightIcon aria-hidden="true" className="rtl:rotate-180" />
            </Button>
          </div>
        ) : null}
      </div>
    )
  }

  const kind = destination ? destinationKindOf(destination) : null
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("conversions.wizard.title")}</DialogTitle>
          <DialogDescription>
            {destination && kind && kind !== "googleAdsAccount"
              ? `${t(destinationKindLabelKey[kind])} · ${destination.name}`
              : (destination?.name ?? t("conversions.wizard.description"))}
          </DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  )
}
