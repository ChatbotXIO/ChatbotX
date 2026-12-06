"use client"

import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { DialogFooter } from "@chatbotx.io/ui/components/ui/dialog"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { metaCapiTestEventCodeSchema } from "@chatbotx.io/utils/meta-capi"
import { Loader2Icon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { useWorkspaceId } from "@/hooks/routing"
import { useSendEvent } from "../hooks/use-send-event"
import { failureLabelKey } from "../lib/event-display"
import { conversionsEventsPath } from "../lib/event-filters"
import { eventLabelKey } from "../lib/labels"
import {
  isTerminalOutcome,
  maskEmail,
  maskPhone,
  OTHER_EVENT,
  type SendEventDraft,
  type SendOutcome,
} from "../lib/send-event"
import { sendRefusalMessageKey } from "../lib/send-refusal"
import { GetTestCodeLink, TestCodeChannelHint } from "./test-code-field"

type ReviewStepProps = {
  draft: SendEventDraft
  destination: ConversionDestinationItem
  /** The key the first step showed; a chat event goes only there. */
  destinationKey: string
  /** The dialog's submission identity; see `useSendEvent`. */
  submissionKey: string
  /** Back to the step before; the footer owns it, next to Send. */
  onBack: () => void
  onClose: () => void
}

function Summary({
  draft,
  destination,
}: Pick<ReviewStepProps, "draft" | "destination">) {
  const t = useTranslations()
  const format = useFormatter()
  const event =
    draft.event === OTHER_EVENT
      ? draft.customName.trim()
      : t(eventLabelKey[draft.event])
  const hasValue = draft.orderNumber === null && Number(draft.value) > 0
  const rows = [
    {
      label: t("conversions.events.columns.customer"),
      value:
        draft.kind === "chat"
          ? (draft.contact?.name ?? "")
          : t("conversions.events.inStoreCustomer"),
    },
    ...(draft.kind === "inStore" && draft.phone.trim()
      ? [
          {
            label: t("conversions.send.customer.phone"),
            value: maskPhone(draft.phone),
          },
        ]
      : []),
    ...(draft.kind === "inStore" && draft.email.trim()
      ? [
          {
            label: t("conversions.send.customer.email"),
            value: maskEmail(draft.email),
          },
        ]
      : []),
    {
      label: t("conversions.send.review.destination"),
      value: destination.name,
    },
    { label: t("conversions.events.columns.event"), value: event },
    ...(draft.orderNumber === null
      ? []
      : [
          {
            label: t("conversions.events.detail.order"),
            value: `#${draft.orderNumber}`,
          },
        ]),
    ...(hasValue
      ? [
          {
            label: t("conversions.events.detail.value"),
            value: draft.currency
              ? format.number(Number(draft.value), {
                  style: "currency",
                  currency: draft.currency,
                })
              : draft.value,
          },
        ]
      : []),
    {
      label: t("conversions.send.review.when"),
      value: draft.occurredAt
        ? format.dateTime(new Date(draft.occurredAt), {
            dateStyle: "medium",
            timeStyle: "short",
          })
        : t(
            draft.orderNumber === null
              ? "conversions.send.review.whenNow"
              : "conversions.send.review.whenFromOrder",
          ),
    },
  ]
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg border p-3 text-sm">
      {rows.map(({ label, value }) => (
        <div className="contents" key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words font-medium">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

const outcomeKey = {
  sent: "conversions.send.result.sent",
  testSent: "conversions.send.result.testSent",
  queued: "conversions.send.result.queued",
  replayed: "conversions.send.result.replayed",
  alreadySent: "conversions.send.result.alreadySent",
} as const

const GOOD_OUTCOMES: readonly SendOutcome["kind"][] = [
  "sent",
  "testSent",
  "queued",
  "replayed",
]

/** The line that tells the seller how the send ended. */
function outcomeText(
  t: ReturnType<typeof useTranslations>,
  outcome: SendOutcome,
) {
  if (outcome.kind === "didNotGoOut") {
    return outcome.reason
      ? t(failureLabelKey[outcome.reason])
      : t("conversions.error.actionFailed")
  }
  if (outcome.kind === "refused") {
    return t(sendRefusalMessageKey[outcome.refusal])
  }
  return t(outcomeKey[outcome.kind])
}

function Outcome({ outcome }: { outcome: SendOutcome }) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const isGood = GOOD_OUTCOMES.includes(outcome.kind)
  return (
    <div className="flex flex-col items-start gap-1">
      <p
        className={
          isGood
            ? "text-emerald-700 text-sm dark:text-emerald-400"
            : "text-destructive text-sm"
        }
        role={isGood ? "status" : "alert"}
      >
        {outcomeText(t, outcome)}
      </p>
      {outcome.kind === "queued" && outcome.eventId ? (
        <Link
          className="text-primary text-sm underline"
          href={conversionsEventsPath(workspaceId, { event: outcome.eventId })}
        >
          {t("conversions.send.result.viewEvent")}
        </Link>
      ) : null}
    </div>
  )
}

/** Step 3: what Meta will receive, whether it can go out, then the test and the real send. */
export function SendEventReviewStep({
  draft,
  destination,
  destinationKey,
  submissionKey,
  onBack,
  onClose,
}: ReviewStepProps) {
  const t = useTranslations()
  const send = useSendEvent({
    draft,
    destination,
    destinationKey,
    submissionKey,
  })
  const [code, setCode] = useState("")
  const parsedCode = metaCapiTestEventCodeSchema.safeParse(code)
  const { check, readiness, outcome, isPending } = send

  // The review is shown only after the draft is final, so it is checked once on arrival.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once on arrival; `check` is a new function every render
  useEffect(() => {
    check()
  }, [])

  // A send that settled the event (sent, queued, failed, replayed) is never sent again from here.
  const canSend =
    readiness.state === "ready" && !isPending && !isTerminalOutcome(outcome)

  return (
    <div className="flex flex-col gap-4">
      <Summary destination={destination} draft={draft} />
      {readiness.state === "checking" ? (
        <p className="flex items-center gap-2 text-muted-foreground text-sm">
          <Loader2Icon className="size-4 animate-spin" />
          {t("conversions.send.review.checking")}
        </p>
      ) : null}
      {readiness.state === "notReady" ? (
        <div className="flex flex-col items-start gap-2" role="alert">
          <p className="font-medium text-destructive text-sm">
            {t("conversions.send.review.notReady")}
          </p>
          <ul className="list-disc ps-5 text-sm">
            {readiness.issues.map((issue) => (
              <li key={issue}>{t(sendRefusalMessageKey[issue])}</li>
            ))}
          </ul>
          <Button onClick={check} size="sm" type="button" variant="outline">
            {t("conversions.send.review.checkAgain")}
          </Button>
        </div>
      ) : null}
      {readiness.state === "ready" ? (
        <p
          className="text-emerald-700 text-sm dark:text-emerald-400"
          role="status"
        >
          {t("conversions.send.review.ready")}
        </p>
      ) : null}
      <div className="flex flex-col gap-1.5">
        <label
          className="font-medium text-sm"
          htmlFor="conversions-send-test-code"
        >
          {t("conversions.send.review.testCode")}
        </label>
        <div className="flex flex-wrap gap-2">
          <Input
            autoComplete="off"
            className="max-w-48 font-mono"
            id="conversions-send-test-code"
            onChange={(event) => setCode(event.target.value)}
            placeholder="TEST12345"
            value={code}
          />
          <Button
            disabled={
              !parsedCode.success ||
              readiness.state !== "ready" ||
              isPending ||
              isTerminalOutcome(outcome)
            }
            onClick={() => send.sendTest(code.trim())}
            type="button"
            variant="outline"
          >
            {t("conversions.send.review.sendTest")}
          </Button>
        </div>
        <p className="text-muted-foreground text-xs">
          {t("conversions.wizard.test.description")}
        </p>
        <TestCodeChannelHint
          channel={draft.kind === "chat" ? "messaging" : "offline"}
        />
        <GetTestCodeLink />
      </div>
      {outcome ? <Outcome outcome={outcome} /> : null}
      <DialogFooter className="gap-2">
        {isTerminalOutcome(outcome) ? (
          <Button onClick={onClose} type="button">
            {t("conversions.send.close")}
          </Button>
        ) : (
          <>
            <Button
              disabled={isPending}
              onClick={onBack}
              type="button"
              variant="ghost"
            >
              {t("actions.back")}
            </Button>
            <Button disabled={!canSend} onClick={send.send} type="button">
              {isPending ? <Loader2Icon className="animate-spin" /> : null}
              {t("actions.send")}
            </Button>
          </>
        )}
      </DialogFooter>
    </div>
  )
}
