"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useSendDestination } from "../hooks/use-send-destination"
import { useSubmissionKey } from "../hooks/use-submission-key"
import { disabledReasonFor } from "../lib/access"
import {
  emptyDraft,
  isCustomerStepComplete,
  isEventStepComplete,
  type SendEventDraft,
} from "../lib/send-event"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"
import { SendEventCustomerStep } from "./send-event-customer-step"
import { SendEventReviewStep } from "./send-event-review-step"
import { SendEventWhatStep } from "./send-event-what-step"

const STEPS = ["customer", "what", "review"] as const
type Step = (typeof STEPS)[number]

const stepTitleKey = {
  customer: "conversions.send.steps.customer",
  what: "conversions.send.steps.what",
  review: "conversions.send.steps.review",
} as const satisfies Record<Step, string>

type SendEventDialogProps = {
  onClose: () => void
  /** Opened from one destination: the event goes there and it cannot be changed. */
  destinationKey?: string
}

/**
 * Report one event to Meta by hand, in three steps: who and where, what
 * happened, then review and send. A chatted customer goes through their latest
 * conversation; an in-store or phone sale is matched by the phone or email given.
 */
export function SendEventDialog({
  onClose,
  destinationKey,
}: SendEventDialogProps) {
  const t = useTranslations()
  const access = useConversionsAccess()
  const locked = destinationKey ?? null
  const [step, setStep] = useState<Step>("customer")
  const [typed, setTyped] = useState<SendEventDraft>(() => emptyDraft(locked))
  // Until a currency is picked, the one the server uses for this route is shown and sent.
  const draft: SendEventDraft = {
    ...typed,
    currency: typed.currency || access.defaultCurrency[typed.kind],
  }
  const update = (patch: Partial<SendEventDraft>) =>
    setTyped((current) => ({ ...current, ...patch }))
  const target = useSendDestination(draft, locked)
  const submissionKey = useSubmissionKey(draft, target.key)
  const reason = disabledReasonFor(access, "write")
  const now = new Date()

  const canContinue =
    reason === null &&
    (step === "customer"
      ? isCustomerStepComplete(draft, access.targetCountry) &&
        target.destination !== null &&
        !target.isChecking &&
        target.block === null
      : isEventStepComplete(draft, now, access.targetCountry))
  const index = STEPS.indexOf(step)
  const previous = STEPS[index - 1]
  const next = STEPS[index + 1]

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("conversions.events.sendEvent")}</DialogTitle>
          <DialogDescription>
            {t("conversions.send.stepOf", {
              step: index + 1,
              total: STEPS.length,
              name: t(stepTitleKey[step]),
            })}
          </DialogDescription>
        </DialogHeader>
        {step === "customer" ? (
          <SendEventCustomerStep
            block={target.block}
            destination={target.destination}
            destinationKey={target.key}
            draft={draft}
            isChecking={target.isChecking}
            lockedDestinationKey={locked}
            onRetry={target.retry}
            update={update}
          />
        ) : null}
        {step === "what" ? (
          <SendEventWhatStep draft={draft} now={now} update={update} />
        ) : null}
        {step === "review" && target.destination && target.key ? (
          <SendEventReviewStep
            destination={target.destination}
            destinationKey={target.key}
            draft={draft}
            onBack={() => setStep("what")}
            onClose={onClose}
            submissionKey={submissionKey}
          />
        ) : null}
        <DisabledReasonHint reason={reason} />
        {next ? (
          <DialogFooter className="gap-2">
            {previous ? (
              <Button
                onClick={() => setStep(previous)}
                type="button"
                variant="ghost"
              >
                {t("actions.back")}
              </Button>
            ) : null}
            <Button
              disabled={!canContinue}
              onClick={() => setStep(next)}
              type="button"
            >
              {t("actions.next")}
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
