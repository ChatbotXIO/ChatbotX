"use client"

import type { ConversionEventDetail } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Loader2Icon, RotateCcwIcon, SendIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useRef, useState } from "react"
import { toast } from "sonner"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { useWorkspaceId } from "@/hooks/routing"
import {
  resendConversionEventAction,
  retryConversionEventAction,
} from "../actions/event"
import { useInvalidateConversions } from "../hooks/use-conversions"
import { disabledReasonFor } from "../lib/access"
import {
  eventActionRefusalMessageKey,
  explainedRefusalKeys,
} from "../lib/event-actions"
import { useConversionsAccess } from "./conversions-access-provider"
import { DisabledReasonHint } from "./disabled-reason-hint"

type EventActionsProps = {
  event: ConversionEventDetail
  /** Opens another event's drawer: the copy a resend made. */
  onOpenEvent: (eventId: string) => void
}

/**
 * Retry (no confirmation: it is the same event again) and "Send as new event"
 * (confirmed: Meta may count one more conversion). Each shows only when the
 * event can still take it; the server decides again on the click.
 */
export function EventActions({ event, onOpenEvent }: EventActionsProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const invalidate = useInvalidateConversions()
  const [confirming, setConfirming] = useState(false)
  // One key per resend, kept after an answer that may have been lost (a network
  // or server error: the copy may exist), or a refusal (an earlier lost
  // attempt may still have committed), so trying again cannot make a second
  // copy. It is dropped only after a confirmed success; another event gets its own.
  const resendKey = useRef<{ eventId: string; key: string } | null>(null)
  const keyForResend = () => {
    if (resendKey.current?.eventId !== event.id) {
      resendKey.current = { eventId: event.id, key: crypto.randomUUID() }
    }
    return resendKey.current.key
  }
  const showRetry = event.actions.retry.allowed
  const showResend = event.actions.resend.allowed
  const explained = explainedRefusalKeys(event.actions)
  const reason = disabledReasonFor(access, "write")

  const retry = useAction(retryConversionEventAction.bind(null, workspaceId), {
    onSuccess: ({ data }) => {
      if (data?.success) {
        toast.success(t("conversions.events.actions.retried"))
        return
      }
      toast.error(
        t(
          data
            ? eventActionRefusalMessageKey[data.refusal]
            : "conversions.error.actionFailed",
        ),
      )
    },
    onError: () => toast.error(t("conversions.error.actionFailed")),
    onSettled: () => {
      invalidate()
    },
  })
  const resend = useAction(
    resendConversionEventAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        setConfirming(false)
        if (data?.success) {
          resendKey.current = null
          toast.success(t("conversions.events.actions.resent"))
          onOpenEvent(data.id)
          return
        }
        toast.error(
          t(
            data
              ? eventActionRefusalMessageKey[data.refusal]
              : "conversions.error.actionFailed",
          ),
        )
      },
      onError: () => {
        setConfirming(false)
        toast.error(t("conversions.error.actionFailed"))
      },
      onSettled: () => {
        invalidate()
      },
    },
  )

  if (!(showRetry || showResend || explained.length > 0)) {
    return null
  }
  return (
    <div className="flex flex-col items-start gap-1 border-t pt-4">
      <div className="flex flex-wrap items-center gap-2">
        {showRetry ? (
          <Button
            disabled={reason !== null || retry.isPending}
            onClick={() => retry.execute({ id: event.id })}
            type="button"
          >
            {retry.isPending ? (
              <Loader2Icon className="animate-spin" />
            ) : (
              <RotateCcwIcon aria-hidden="true" />
            )}
            {t("actions.retry")}
          </Button>
        ) : null}
        {showResend ? (
          <Button
            disabled={reason !== null}
            onClick={() => setConfirming(true)}
            type="button"
            variant="outline"
          >
            <SendIcon aria-hidden="true" />
            {t("conversions.events.actions.resend")}
          </Button>
        ) : null}
      </div>
      <DisabledReasonHint reason={reason} />
      {explained.map((key) => (
        <p className="text-muted-foreground text-xs" key={key}>
          {t(key)}
        </p>
      ))}
      <ConfirmDialog
        confirmLabel={t("conversions.events.actions.resendConfirm")}
        description={t("conversions.events.actions.resendWarning")}
        isPending={resend.isPending}
        onConfirm={() =>
          resend.execute({ id: event.id, idempotencyKey: keyForResend() })
        }
        onOpenChange={setConfirming}
        open={confirming}
        title={t("conversions.events.actions.resend")}
      />
    </div>
  )
}
