"use client"

import type { MetaCapiFailureReason } from "@chatbotx.io/business"
import { metaDestinationKey } from "@chatbotx.io/business/conversions/destination-key"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  InputGroup,
  InputGroupInput,
} from "@chatbotx.io/ui/components/ui/input-group"
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@chatbotx.io/ui/components/ui/toggle-group"
import { createId } from "@chatbotx.io/utils"
import {
  META_CAPI_ORDER_ID_MAX_LENGTH,
  type MetaCapiManualSignal,
  metaCapiChannelSchema,
  metaCapiManualSignals,
} from "@chatbotx.io/utils/meta-capi"
import { useQuery } from "@tanstack/react-query"
import { Loader2Icon, SettingsIcon, ZapIcon } from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { type FormEvent, useRef, useState } from "react"
import { toast } from "sonner"
import { conversionsDestinationPath } from "@/features/conversions/lib/destination-path"
import { orpc } from "@/lib/orpc/query"
import { sendManualCapiEventAction } from "../actions/send-manual-capi-event.action"
import { getMetaCapiEventLabel } from "../lib/event-label"
import { CurrencySelect } from "./currency-select"

type ManualCapiSignalPopoverProps = {
  workspaceId: string
  conversationId: string
  /** Channels of the conversation's contact inboxes; the button needs a CAPI one. */
  channels: readonly string[]
}

type SignalInputKind = MetaCapiManualSignal["input"]
type ManualEventName = MetaCapiManualSignal["eventName"]

/** What the send action returned: the final outcome, or the stored one for a replayed key. */
type SentEvent = NonNullable<
  Awaited<ReturnType<typeof sendManualCapiEventAction>>
>["data"]

type SentStatus = NonNullable<SentEvent>["status"]

const ERROR_LOG_PATH = "error-logs"

/**
 * A delivery that failed after being attempted (a Meta refusal or a timeout)
 * writes an Error Log row; a precondition failure does not.
 */
const errorLogByFailureReason = {
  notConnected: false,
  noClickId: false,
  outcomeUnknown: true,
  expired: false,
  deliveryFailed: true,
} as const satisfies Record<MetaCapiFailureReason, boolean>

const supportKeys = {
  unsupportedChannel: "metaConversions.manualSignal.support.unsupportedChannel",
  unsupportedLogin: "metaConversions.manualSignal.support.unsupportedLogin",
} as const

const connectionKeys = {
  notConnected: "metaConversions.manualSignal.connection.notConnected",
  reconnect: "metaConversions.manualSignal.connection.reconnect",
} as const

const failureReasonKeys = {
  notConnected: "metaConversions.manualSignal.failureReason.notConnected",
  noClickId: "metaConversions.manualSignal.failureReason.noClickId",
  outcomeUnknown: "metaConversions.manualSignal.failureReason.outcomeUnknown",
  expired: "metaConversions.manualSignal.failureReason.expired",
  deliveryFailed: "metaConversions.manualSignal.failureReason.deliveryFailed",
} as const satisfies Record<MetaCapiFailureReason, string>

const resultKeys = {
  sending: "metaConversions.manualSignal.result.sending",
  sent: "metaConversions.manualSignal.result.sent",
  failed: "metaConversions.manualSignal.result.failed",
  unconfirmed: "metaConversions.manualSignal.result.unconfirmed",
  alreadyRequested: "metaConversions.manualSignal.result.alreadyRequested",
} as const

type ResultHeadline = keyof typeof resultKeys

type SignalFields = {
  value: string
  currency: string | null
  orderId: string
}

const EMPTY_FIELDS: SignalFields = {
  value: "",
  currency: null,
  orderId: "",
}

/** The fields plus the identifier as shown: what was typed, else the contact's. */
type SendableFields = SignalFields & { identifier: string }

/** Whether the fields are enough to send, per input kind. */
const readyByKind = {
  orderValue: (fields: SendableFields) => fields.value.trim() !== "",
  customerIdentifier: (fields: SendableFields) =>
    fields.identifier.trim() !== "",
} as const satisfies Record<
  SignalInputKind,
  (fields: SendableFields) => boolean
>

/** The action payload of one input kind; the other kind's fields are not sent. */
const payloadByKind = {
  orderValue: (fields: SendableFields, defaultCurrency: string) => ({
    value: fields.value.trim(),
    currency: fields.currency ?? defaultCurrency,
    ...(fields.orderId.trim() ? { orderId: fields.orderId.trim() } : {}),
  }),
  customerIdentifier: (fields: SendableFields) =>
    fields.identifier.includes("@")
      ? { email: fields.identifier.trim() }
      : { phone: fields.identifier.trim() },
} as const satisfies Record<
  SignalInputKind,
  (fields: SendableFields, defaultCurrency: string) => object
>

const findSignal = (eventName: ManualEventName) =>
  metaCapiManualSignals.find((signal) => signal.eventName === eventName) ??
  metaCapiManualSignals[0]

export function ManualCapiSignalPopover({
  channels,
  ...props
}: ManualCapiSignalPopoverProps) {
  // Shown whenever the conversation reaches a CAPI channel, in every composer
  // state; the popover explains a missing connection, so no request decides it.
  if (!channels.some((c) => metaCapiChannelSchema.safeParse(c).success)) {
    return null
  }
  // A new conversation starts from a clean popover: fields, key, result.
  return <ManualCapiSignalPanel key={props.conversationId} {...props} />
}

function ManualCapiSignalPanel({
  workspaceId,
  conversationId,
}: Omit<ManualCapiSignalPopoverProps, "channels">) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const [eventName, setEventName] = useState<ManualEventName>(
    metaCapiManualSignals[0].eventName,
  )
  const [fields, setFields] = useState<SignalFields>(EMPTY_FIELDS)
  // null until the member types: the contact's phone or email is shown meanwhile.
  const [typedIdentifier, setTypedIdentifier] = useState<string | null>(null)
  const [sent, setSent] = useState<SentEvent | null>(null)
  const [sendError, setSendError] = useState<string | null>(null)
  // One key per distinct request: a double click or a retry after a lost
  // response replays it; any edit or a finished send starts a new request.
  const idempotencyKey = useRef<string | null>(null)
  const inFlight = useRef(false)
  const signal = findSignal(eventName)

  const stateQuery = useQuery({
    ...orpc.metaConversionsAPI.signalState.queryOptions({
      input: { workspaceId, conversationId },
    }),
    enabled: open,
    // Connection and test mode can change between opens: every open refetches.
    staleTime: 0,
  })
  const state = stateQuery.data
  const sendable: SendableFields = {
    ...fields,
    identifier: typedIdentifier ?? state?.customerIdentifier ?? "",
  }

  const { executeAsync, isExecuting } = useAction(
    sendManualCapiEventAction.bind(null, workspaceId, conversationId),
  )

  const startNewRequest = () => {
    idempotencyKey.current = null
    setSent(null)
    setSendError(null)
  }

  const resetForNextSignal = () => {
    startNewRequest()
    setFields(EMPTY_FIELDS)
    setTypedIdentifier(null)
  }

  const editFields = (patch: Partial<SignalFields>) => {
    startNewRequest()
    setFields((current) => ({ ...current, ...patch }))
  }

  const editIdentifier = (identifier: string) => {
    startNewRequest()
    setTypedIdentifier(identifier)
  }

  const selectSignal = (next: ManualEventName) => {
    startNewRequest()
    setEventName(next)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    // The popover renders in a portal, but React events bubble through the
    // component tree: without this the composer form around it would submit too.
    event.stopPropagation()
    if (inFlight.current || !state || !readyByKind[signal.input](sendable)) {
      return
    }
    inFlight.current = true
    setSendError(null)
    try {
      // Frozen for this submit: the key and the payload travel together.
      idempotencyKey.current ??= createId()
      const result = await executeAsync({
        eventName: signal.eventName,
        idempotencyKey: idempotencyKey.current,
        ...payloadByKind[signal.input](sendable, state.defaultCurrency),
      })
      if (result?.data?.status === "sent") {
        // Delivered (or a replay of a delivered key): confirm with a toast and
        // leave the popover clean for the next signal.
        toast.success(
          t(
            result.data.duplicate
              ? resultKeys.alreadyRequested
              : resultKeys.sent,
          ),
        )
        resetForNextSignal()
        setOpen(false)
      } else if (result?.data) {
        setSent(result.data)
        // A still-sending event may have reached Meta: keep the key so the
        // next click replays it instead of sending a second event.
        if (result.data.status !== "sending") {
          idempotencyKey.current = null
        }
      } else {
        setSendError(
          result?.serverError ?? t("metaConversions.manualSignal.sendFailed"),
        )
      }
    } catch {
      setSendError(t("metaConversions.manualSignal.sendFailed"))
    } finally {
      inFlight.current = false
    }
  }

  const capiChannel = metaCapiChannelSchema.safeParse(state?.inbox.channel)
  const conversionsHref =
    state?.integrationId && capiChannel.success
      ? conversionsDestinationPath(
          workspaceId,
          metaDestinationKey({
            channel: capiChannel.data,
            inboxId: state.inbox.id,
            integrationId: state.integrationId,
          }),
        )
      : null

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={t("metaConversions.manualSignal.openLabel")}
            className="px-2 py-1.5 [&_svg]:size-5"
            size="sm"
            type="button"
            variant="ghost"
          >
            <ZapIcon />
          </Button>
        }
      />
      <PopoverContent
        align="end"
        className="w-[min(20rem,calc(100vw-1rem))] gap-3 p-3"
        side="top"
      >
        <PopoverHeader className="gap-1">
          <div className="flex items-start justify-between gap-2">
            <PopoverTitle>
              {t("metaConversions.manualSignal.title")}
            </PopoverTitle>
            {conversionsHref && (
              <Link
                aria-label={t("metaConversions.manualSignal.settingsLabel")}
                className="rounded-md p-1 text-muted-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
                href={conversionsHref}
                onClick={() => setOpen(false)}
              >
                <SettingsIcon className="size-4" />
              </Link>
            )}
          </div>
        </PopoverHeader>

        {stateQuery.isPending && <PanelSkeleton />}

        {stateQuery.isError && (
          <div className="flex flex-col items-start gap-2" role="alert">
            <p className="text-destructive text-sm">
              {t("metaConversions.manualSignal.loadFailed")}
            </p>
            <Button
              onClick={() => stateQuery.refetch()}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("actions.retry")}
            </Button>
          </div>
        )}

        {state && !state.canSend && (
          <p className="text-muted-foreground text-sm" role="status">
            {t("metaConversions.manualSignal.noPermission")}
          </p>
        )}

        {state?.canSend && state.support !== "supported" && (
          <p className="text-muted-foreground text-sm">
            {t(supportKeys[state.support])}
          </p>
        )}

        {state?.canSend &&
          state.support === "supported" &&
          state.connection !== "connected" && (
            <div className="flex flex-col items-start gap-2 text-sm">
              <p className="text-muted-foreground">
                {t(connectionKeys[state.connection])}
              </p>
              {conversionsHref && (
                <Button
                  nativeButton={false}
                  render={
                    <Link
                      href={conversionsHref}
                      onClick={() => setOpen(false)}
                    />
                  }
                  size="sm"
                  variant="outline"
                >
                  {t("metaConversions.summary.manage")}
                </Button>
              )}
            </div>
          )}

        {state?.canSend &&
          state.support === "supported" &&
          state.connection === "connected" && (
            <form className="flex flex-col gap-3" onSubmit={submit}>
              {state.testMode && (
                <p
                  className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-amber-800 text-xs dark:text-amber-300"
                  role="status"
                >
                  {t("metaConversions.manualSignal.testMode")}
                </p>
              )}
              <div className="flex flex-col gap-1.5">
                <span
                  className="font-medium text-sm"
                  id="manual-capi-signal-label"
                >
                  {t("metaConversions.manualSignal.signalLabel")}
                </span>
                <ToggleGroup
                  aria-labelledby="manual-capi-signal-label"
                  className="grid w-full grid-cols-2 gap-1.5"
                  disabled={isExecuting}
                  onValueChange={(next) => {
                    const chosen = metaCapiManualSignals.find(
                      (item) => item.eventName === next[0],
                    )
                    if (chosen) {
                      selectSignal(chosen.eventName)
                    }
                  }}
                  value={[eventName]}
                >
                  {metaCapiManualSignals.map((item) => (
                    <ToggleGroupItem
                      className="h-8 rounded-md border border-input px-2 text-xs data-pressed:border-primary data-pressed:bg-transparent data-pressed:text-primary"
                      key={item.eventName}
                      value={item.eventName}
                    >
                      {getMetaCapiEventLabel(item.eventName, t)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>

              {signal.input === "customerIdentifier" ? (
                <div className="flex flex-col gap-1.5">
                  <label
                    className="font-medium text-sm"
                    htmlFor="manual-capi-signal-identifier"
                  >
                    {t("metaConversions.manualSignal.identifierLabel")}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <InputGroup className="min-w-0 flex-1">
                      <InputGroupInput
                        autoComplete="off"
                        disabled={isExecuting}
                        id="manual-capi-signal-identifier"
                        onChange={(e) => editIdentifier(e.target.value)}
                        value={sendable.identifier}
                      />
                    </InputGroup>
                    <SendButton
                      busy={isExecuting}
                      disabled={!readyByKind.customerIdentifier(sendable)}
                    />
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex flex-col gap-1.5">
                    <label
                      className="font-medium text-sm"
                      htmlFor="manual-capi-signal-order-id"
                    >
                      {t("metaConversions.manualSignal.orderIdLabel")}
                    </label>
                    <InputGroup>
                      <InputGroupInput
                        autoComplete="off"
                        disabled={isExecuting}
                        id="manual-capi-signal-order-id"
                        maxLength={META_CAPI_ORDER_ID_MAX_LENGTH}
                        onChange={(e) =>
                          editFields({ orderId: e.target.value })
                        }
                        value={fields.orderId}
                      />
                    </InputGroup>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label
                      className="font-medium text-sm"
                      htmlFor="manual-capi-signal-value"
                    >
                      {t("metaConversions.manualSignal.valueLabel")}
                    </label>
                    <div className="flex items-center gap-1.5">
                      <InputGroup className="min-w-0 flex-1">
                        <InputGroupInput
                          disabled={isExecuting}
                          id="manual-capi-signal-value"
                          inputMode="decimal"
                          min="0"
                          onChange={(e) =>
                            editFields({ value: e.target.value })
                          }
                          step="any"
                          type="number"
                          value={fields.value}
                        />
                      </InputGroup>
                      <CurrencySelect
                        disabled={isExecuting}
                        onValueChange={(currency) => editFields({ currency })}
                        value={fields.currency ?? state.defaultCurrency}
                      />
                      <SendButton
                        busy={isExecuting}
                        disabled={!readyByKind.orderValue(sendable)}
                      />
                    </div>
                  </div>
                </>
              )}
            </form>
          )}

        <div aria-live="polite" className="text-sm" role="status">
          {sendError && <p className="text-destructive">{sendError}</p>}
          {sent && (
            <SendResult
              duplicate={sent.duplicate}
              failureReason={sent.failureReason}
              onNavigate={() => setOpen(false)}
              status={sent.status}
              workspaceId={workspaceId}
            />
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function SendButton({ busy, disabled }: { busy: boolean; disabled: boolean }) {
  const t = useTranslations()
  return (
    <Button disabled={disabled || busy} size="sm" type="submit">
      {busy && <Loader2Icon aria-hidden className="size-4 animate-spin" />}
      {t("actions.send")}
    </Button>
  )
}

function PanelSkeleton() {
  return (
    <div
      aria-hidden
      className="flex flex-col gap-2"
      data-testid="signal-skeleton"
    >
      <Skeleton className="h-4 w-16" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-8 w-full" />
    </div>
  )
}

/** What a status means for the member; an unconfirmed send may have reached Meta. */
const resultOutcome = (
  status: SentStatus,
  failureReason: MetaCapiFailureReason | null,
): ResultHeadline => {
  if (status === "sending") {
    return "sending"
  }
  if (failureReason === "outcomeUnknown") {
    return "unconfirmed"
  }
  return "failed"
}

function SendResult({
  duplicate,
  failureReason,
  onNavigate,
  status,
  workspaceId,
}: {
  duplicate: boolean
  failureReason: MetaCapiFailureReason | null
  onNavigate: () => void
  status: SentStatus
  workspaceId: string
}) {
  const t = useTranslations()
  const failed = status !== "sending"
  const outcome = resultOutcome(status, failureReason)
  const headline: ResultHeadline = duplicate ? "alreadyRequested" : outcome
  return (
    <div className="flex flex-col gap-1">
      <p className={failed && !duplicate ? "text-destructive" : undefined}>
        {t(resultKeys[headline])}
      </p>
      {duplicate && (
        <p className={failed ? "text-destructive" : "text-muted-foreground"}>
          {t(resultKeys[outcome])}
        </p>
      )}
      {failed && failureReason && (
        <p className="text-muted-foreground">
          {t(failureReasonKeys[failureReason])}
        </p>
      )}
      {failed && failureReason && errorLogByFailureReason[failureReason] && (
        <Link
          className="text-primary underline-offset-2 hover:underline"
          href={`/space/${workspaceId}/${ERROR_LOG_PATH}`}
          onClick={onNavigate}
        >
          {t("metaConversions.manualSignal.openErrorLog")}
        </Link>
      )}
    </div>
  )
}
