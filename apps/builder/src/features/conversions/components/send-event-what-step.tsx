"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { ChevronDownIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { CurrencySelect } from "@/features/meta-conversions/components/currency-select"
import { useContactOrders } from "../hooks/use-conversions"
import { eventLabelKey } from "../lib/labels"
import {
  eventsForCustomer,
  identifierIssues,
  OTHER_EVENT,
  oldestSendableAt,
  type PickedEvent,
  type SendEventDraft,
  sendWindowDays,
  whenIssue,
} from "../lib/send-event"
import { ChoiceChips } from "./choice-chips"
import { useConversionsAccess } from "./conversions-access-provider"
import { LabeledInput } from "./labeled-input"

type WhatStepProps = {
  draft: SendEventDraft
  update: (patch: Partial<SendEventDraft>) => void
  now: Date
}

/** `datetime-local` takes the local wall time without a zone. */
const toLocalInputValue = (date: Date): string => {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}

/** Events that carry no money: a lead is matched by contact details, a free-named event may have none. */
const isMoneyEvent = (event: PickedEvent): boolean =>
  event !== "lead" && event !== OTHER_EVENT

function OrderPicker({
  draft,
  update,
}: Pick<WhatStepProps, "draft" | "update">) {
  const t = useTranslations()
  const format = useFormatter()
  const orders = useContactOrders(
    draft.kind === "chat" ? (draft.contact?.id ?? null) : null,
  )
  if (orders.isPending && draft.contact) {
    return <Skeleton className="h-16 w-full" />
  }
  if (orders.isError) {
    return (
      <div
        className="flex flex-col items-start gap-1.5 rounded-lg border border-destructive/30 p-3 text-sm"
        role="alert"
      >
        <p>{t("conversions.send.what.ordersFailed")}</p>
        <Button
          onClick={() => orders.refetch()}
          size="sm"
          type="button"
          variant="outline"
        >
          {t("actions.retry")}
        </Button>
      </div>
    )
  }
  const items = orders.data?.data ?? []
  if (items.length === 0) {
    return null
  }
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-medium text-sm">
        {t("conversions.send.what.pickOrder")}
      </span>
      <ul className="flex flex-col gap-1">
        {items.map((order) => {
          const selected = draft.orderNumber === order.number
          return (
            <li key={order.id}>
              <Button
                aria-pressed={selected}
                className={cn(
                  "h-auto w-full justify-between gap-2 py-2",
                  selected && "border-primary bg-primary/10 text-primary",
                )}
                onClick={() =>
                  update({
                    orderNumber: selected ? null : order.number,
                    value: "",
                    currency: "",
                  })
                }
                type="button"
                variant="outline"
              >
                <span>#{order.number}</span>
                <span className="text-muted-foreground text-xs">
                  {format.dateTime(order.createdAt, { dateStyle: "medium" })}
                </span>
                <span className="tabular-nums">
                  {format.number(order.total, {
                    style: "currency",
                    currency: order.currency,
                  })}
                </span>
              </Button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** An order of the workspace reports its own value and products: a number, not typed money. */
function InStoreOrderNumber({
  draft,
  update,
}: Pick<WhatStepProps, "draft" | "update">) {
  const t = useTranslations()
  return (
    <LabeledInput
      autoComplete="off"
      hint={t("conversions.send.what.orderNumberHelp")}
      inputMode="numeric"
      label={t("conversions.send.what.orderNumber")}
      min="1"
      onChange={(event) => {
        const number = Number(event.target.value)
        update({
          orderNumber: Number.isInteger(number) && number > 0 ? number : null,
          value: "",
          currency: "",
        })
      }}
      step="1"
      type="number"
      value={draft.orderNumber ?? ""}
    />
  )
}

function ValueFields({
  draft,
  update,
}: Pick<WhatStepProps, "draft" | "update">) {
  const t = useTranslations()
  if (draft.orderNumber !== null) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("conversions.send.what.fromOrder", { number: draft.orderNumber })}
      </p>
    )
  }
  return (
    <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
      <LabeledInput
        autoComplete="off"
        inputMode="decimal"
        label={t("conversions.events.detail.value")}
        min="0"
        onChange={(event) => update({ value: event.target.value })}
        step="any"
        type="number"
        value={draft.value}
      />
      <div className="flex flex-col gap-1.5 text-sm">
        <span className="font-medium">
          {t("conversions.send.what.currency")}
        </span>
        <CurrencySelect
          className="w-full"
          onValueChange={(currency) => update({ currency })}
          placeholder={t("conversions.send.what.currencyPlaceholder")}
          value={draft.currency}
        />
      </div>
    </div>
  )
}

/** Step 2: what happened, and what it was worth. */
export function SendEventWhatStep({ draft, update, now }: WhatStepProps) {
  const t = useTranslations()
  const access = useConversionsAccess()
  const isInStore = draft.kind === "inStore"
  const kindWindow = sendWindowDays[draft.kind]
  const issues = identifierIssues(draft, access.targetCountry)
  const when = whenIssue(draft, now)
  let whenError: string | undefined
  if (when === "future") {
    whenError = t("conversions.send.refusals.eventInFuture")
  } else if (when) {
    // An unreadable time reads as outside the window.
    whenError = t("conversions.send.refusals.eventTooOld")
  }
  return (
    <div className="flex flex-col gap-4">
      <ChoiceChips<PickedEvent>
        label={t("conversions.events.columns.event")}
        onChange={(event) => update({ event, orderNumber: null })}
        options={eventsForCustomer[draft.kind].map((event) => ({
          value: event,
          label:
            event === OTHER_EVENT
              ? t("conversions.send.what.other")
              : t(eventLabelKey[event]),
        }))}
        value={draft.event}
      />
      {draft.event === OTHER_EVENT ? (
        <LabeledInput
          label={t("conversions.send.what.customName")}
          maxLength={50}
          onChange={(event) => update({ customName: event.target.value })}
          value={draft.customName}
        />
      ) : null}
      {draft.kind === "chat" && draft.event === "lead" ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <LabeledInput
            autoComplete="off"
            error={
              issues.phone
                ? t("conversions.send.customer.phoneInvalid")
                : undefined
            }
            inputMode="tel"
            label={t("conversions.send.customer.phone")}
            onChange={(event) => update({ phone: event.target.value })}
            value={draft.phone}
          />
          <LabeledInput
            autoComplete="off"
            error={
              issues.email
                ? t("conversions.send.customer.emailInvalid")
                : undefined
            }
            inputMode="email"
            label={t("conversions.send.customer.email")}
            onChange={(event) => update({ email: event.target.value })}
            value={draft.email}
          />
          <p className="text-muted-foreground text-xs sm:col-span-2">
            {t("conversions.send.what.leadIdentifier")}
          </p>
        </div>
      ) : null}
      {draft.event === "lead" ? null : (
        <>
          {isMoneyEvent(draft.event) &&
          draft.kind === "chat" &&
          access.canUseOrders ? (
            <OrderPicker draft={draft} update={update} />
          ) : null}
          {isMoneyEvent(draft.event) && isInStore && access.canUseOrders ? (
            <InStoreOrderNumber draft={draft} update={update} />
          ) : null}
          <ValueFields draft={draft} update={update} />
        </>
      )}
      <LabeledInput
        error={whenError}
        hint={t(
          isInStore
            ? "conversions.send.what.whenHelp"
            : "conversions.send.what.chatWindow",
          { days: kindWindow },
        )}
        label={t("conversions.send.what.when")}
        max={toLocalInputValue(now)}
        min={toLocalInputValue(oldestSendableAt(draft.kind, now))}
        onChange={(event) => update({ occurredAt: event.target.value })}
        type="datetime-local"
        value={draft.occurredAt}
      />
      <Collapsible>
        <CollapsibleTrigger
          render={
            <Button className="px-0" type="button" variant="ghost">
              {t("conversions.send.what.moreDetails")}
              <ChevronDownIcon aria-hidden="true" />
            </Button>
          }
        />
        <CollapsibleContent className="pt-1 text-muted-foreground text-sm">
          {t("conversions.send.what.actionSource", {
            source: t(
              isInStore
                ? "conversions.events.matchedInStore"
                : "conversions.send.customer.chat",
            ),
          })}
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}
