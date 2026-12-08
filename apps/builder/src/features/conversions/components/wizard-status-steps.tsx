"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { isMetaSetup } from "@chatbotx.io/business/conversions/setup-vocabulary"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { toast } from "sonner"
import { saveCapiTestEventCodeAction } from "@/features/meta-conversions/actions/save-capi-test-event-code.action"
import { useWorkspaceId } from "@/hooks/routing"
import { disabledReasonFor } from "../lib/access"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"

type StepProps = {
  destination: ConversionDestinationItem
  onChanged: () => void
}

const stepOf = (
  destination: ConversionDestinationItem,
  key: "live" | "receiving",
) =>
  isMetaSetup(destination.setup)
    ? destination.setup.steps.find((step) => step.key === key)
    : undefined

/** Turn test mode off: a fix, so it is immediate and needs no confirmation. */
function useTurnOffTestMode(
  destination: Pick<ConversionDestinationItem, "channel" | "integrationId">,
  onChanged: () => void,
) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const action = useAction(
    saveCapiTestEventCodeAction.bind(
      null,
      workspaceId,
      destination.integrationId,
    ),
    {
      onSuccess: () => {
        toast.success(t("conversions.testMode.turnedOff"))
        onChanged()
      },
      // The server's own text is English: say only what the member can act on.
      onError: () => {
        toast.error(t("conversions.error.actionFailed"))
      },
    },
  )
  return {
    isPending: action.isPending,
    turnOff: () => {
      if (destination.channel) {
        action.execute({ channel: destination.channel, testEventCode: "" })
      }
    },
  }
}

/** Step 4: events are live, or test mode is still on ("Turn off test mode", super admin only). */
export function LiveStep({ destination, onChanged }: StepProps) {
  const t = useTranslations()
  const access = useConversionsAccess()
  const disabledReason = disabledReasonFor(access, "admin")
  const { isPending, turnOff } = useTurnOffTestMode(destination, onChanged)
  const step = stepOf(destination, "live")

  if (step?.reasonCode !== "testModeOn") {
    return <p className="text-sm">{t("conversions.wizard.live.on")}</p>
  }
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-sm">{t("conversions.wizard.live.testModeOn")}</p>
      <Button
        disabled={disabledReason !== null || isPending}
        onClick={turnOff}
        type="button"
      >
        {isPending ? <Loader2Icon className="animate-spin" /> : null}
        {t("conversions.fix.turnOffTestMode")}
      </Button>
      <DisabledReasonHint reason={disabledReason} />
    </div>
  )
}

/** Step 5: waiting for the first event is not an error; say when events go out. */
export function ReceivingStep({ destination }: StepProps) {
  const t = useTranslations()
  const format = useFormatter()
  const step = stepOf(destination, "receiving")

  if (step?.reasonCode === "highFailureRate") {
    return (
      <p className="text-destructive text-sm" role="alert">
        {t("conversions.reasonHelp.highFailureRate")}
      </p>
    )
  }
  if (step?.status === "done" && destination.lastSentAt) {
    return (
      <p className="text-sm">
        {t("conversions.wizard.receiving.done", {
          when: format.dateTime(destination.lastSentAt, {
            dateStyle: "medium",
            timeStyle: "short",
          }),
        })}
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="font-medium">{t("conversions.wizard.receiving.waiting")}</p>
      <p className="text-muted-foreground">
        {t("conversions.wizard.receiving.explain")}
      </p>
    </div>
  )
}
