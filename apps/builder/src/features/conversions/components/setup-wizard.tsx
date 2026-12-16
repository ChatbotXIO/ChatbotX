"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import {
  type ConversionSetupStepKey,
  conversionSetupStepKeySchema,
  isMetaSetup,
} from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  LockIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { FilterSelect } from "@/components/filter-select"
import {
  useConversionDestination,
  useInvalidateConversions,
} from "../hooks/use-conversions"
import {
  destinationKindOf,
  firstUnfinishedStep,
  setupStepLabelKey,
  stepDisplayStatus,
  stepStatusKey,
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
  /** Opens Edit connection (over the wizard) for a connected destination. */
  onEditConnection: (destinationKey: string) => void
}

/**
 * The steps as a vertical list beside the step's content: each one names its
 * status, and the list grows downward when a step is added. A long label wraps
 * inside its own row, never cut. On a phone the list becomes one dropdown above
 * the content.
 */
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
  const items = STEP_KEYS.map((key, index) => {
    const found = steps.find((step) => step.key === key)
    return {
      key,
      label: `${index + 1}. ${t(setupStepLabelKey[key])}`,
      status: found ? stepDisplayStatus(found) : "blocked",
    } as const
  })
  return (
    <>
      <div className="sm:hidden">
        <FilterSelect
          label={t("conversions.wizard.title")}
          onChange={onSelect}
          options={items.map(({ key, label }) => ({ value: key, label }))}
          value={current}
        />
      </div>
      <ol className="hidden flex-col gap-1 self-start sm:sticky sm:top-0 sm:flex">
        {items.map(({ key, label, status }) => {
          const Icon = stepIcon[status]
          return (
            <li key={key}>
              <button
                aria-current={key === current ? "step" : undefined}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-start transition-colors hover:bg-muted",
                  key === current && "bg-muted",
                )}
                onClick={() => onSelect(key)}
                type="button"
              >
                <span
                  className={cn(
                    "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full",
                    status === "done" && "bg-emerald-500 text-white",
                    status === "actionNeeded" && "bg-amber-500 text-white",
                    status !== "done" &&
                      status !== "actionNeeded" &&
                      "bg-muted-foreground/15 text-muted-foreground",
                  )}
                >
                  <Icon aria-hidden="true" className="size-3" />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span
                    className={cn(
                      "break-words text-sm",
                      key === current && "font-medium",
                    )}
                  >
                    {label}
                  </span>
                  <span className="break-words text-muted-foreground text-xs">
                    {t(stepStatusKey[status])}
                  </span>
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </>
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
  onEditConnection,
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
  let footer: ReactNode = null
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
    const index = STEP_KEYS.indexOf(current)
    const previous = STEP_KEYS[index - 1]
    const next = STEP_KEYS[index + 1]
    const bodies = {
      connect: (
        <ConnectStep
          destination={destination}
          onChanged={invalidate}
          onEditConnection={onEditConnection}
          whatsapp={whatsapp}
        />
      ),
      whenToSend: (
        <RulesStep destination={destination} onChanged={invalidate} />
      ),
      testSend: <TestStep destination={destination} onChanged={invalidate} />,
      live: <LiveStep destination={destination} onChanged={invalidate} />,
      receiving: (
        <ReceivingStep destination={destination} onChanged={invalidate} />
      ),
    } as const satisfies Record<ConversionSetupStepKey, ReactNode>
    body = (
      <div className="grid gap-4 sm:grid-cols-[13rem_minmax(0,1fr)] sm:gap-6">
        <Stepper
          current={current}
          destination={destination}
          onSelect={onStepChange}
        />
        {/* The step itself, beside the list: no card of its own, one rule between. */}
        <div className="flex min-w-0 flex-col gap-3 sm:min-h-64 sm:border-s sm:ps-6">
          {stepStatus === "blocked" && current !== "connect" ? (
            <p className="text-muted-foreground text-sm">
              {t("conversions.wizard.blocked")}
            </p>
          ) : (
            bodies[current]
          )}
        </div>
      </div>
    )
    footer = (
      <DialogFooter className="sticky -bottom-4 z-10 bg-popover sm:justify-between">
        {previous ? (
          <Button
            onClick={() => onStepChange(previous)}
            type="button"
            variant="ghost"
          >
            <ChevronLeftIcon aria-hidden="true" className="rtl:rotate-180" />
            {t("actions.back")}
          </Button>
        ) : (
          <span aria-hidden="true" className="hidden sm:block" />
        )}
        {next ? (
          <Button onClick={() => onStepChange(next)} type="button">
            {t("actions.next")}
            <ChevronRightIcon aria-hidden="true" className="rtl:rotate-180" />
          </Button>
        ) : (
          <Button onClick={onClose} type="button">
            {t("conversions.rule.dialog.done")}
          </Button>
        )}
      </DialogFooter>
    )
  }

  const kind = destination ? destinationKindOf(destination) : null
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{t("conversions.wizard.title")}</DialogTitle>
          <DialogDescription>
            {destination && kind && kind !== "googleAdsAccount"
              ? `${t(destinationKindLabelKey[kind])} · ${destination.name}`
              : (destination?.name ?? t("conversions.wizard.description"))}
          </DialogDescription>
        </DialogHeader>
        {body}
        {footer}
      </DialogContent>
    </Dialog>
  )
}
