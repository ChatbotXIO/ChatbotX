"use client"

import type { ConversionEventDetail } from "@chatbotx.io/business"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@chatbotx.io/ui/components/ui/collapsible"
import { ChevronDownIcon } from "lucide-react"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import type { ReactNode } from "react"
import { useWorkspaceId } from "@/hooks/routing"
import {
  useCustomerLabels,
  useDestinationLabel,
  useSourceLabels,
} from "../hooks/use-event-labels"
import { eventName, eventStatusLabel, eventValue } from "../lib/event-display"
import { matchedByLabelKey } from "../lib/labels"
import { useConversionsAccess } from "./conversions-access-provider"

type EventProps = { event: ConversionEventDetail }

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium text-sm">{title}</h3>
      {children}
    </section>
  )
}

function Rows({ rows }: { rows: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(({ label, value }) => (
        <div className="contents" key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function useDateTime() {
  const format = useFormatter()
  return (date: Date) =>
    format.dateTime(date, { dateStyle: "medium", timeStyle: "short" })
}

/** The "what the platform got" section's title, per platform. */
const receivedTitleKey = {
  meta: "conversions.events.detail.receivedMeta",
  google: "conversions.events.detail.receivedGoogle",
  tiktok: "conversions.events.detail.receivedTiktok",
} as const satisfies Record<ConversionEventDetail["platform"], string>

/** What the platform was told: the event, its value, the order and when it happened. */
export function ReceivedSection({ event }: EventProps) {
  const t = useTranslations()
  const format = useFormatter()
  const workspaceId = useWorkspaceId()
  const dateTime = useDateTime()
  const access = useConversionsAccess()
  const value = eventValue(format, event)
  // The order page needs the `ecommerce` permission: without it the order is only named.
  const orderLabel =
    event.externalOrderId ??
    (access.canUseOrders ? t("conversions.events.detail.openOrder") : null)
  const orderRow =
    event.orderId && orderLabel
      ? {
          label: t("conversions.events.detail.order"),
          value: access.canUseOrders ? (
            <Link
              className="text-primary underline"
              href={`/space/${workspaceId}/orders/${event.orderId}`}
            >
              {orderLabel}
            </Link>
          ) : (
            orderLabel
          ),
        }
      : null
  const rows = [
    {
      label: t("conversions.events.columns.event"),
      value: eventName(t, event),
    },
    ...(value ? [{ label: t("conversions.events.detail.value"), value }] : []),
    ...(orderRow ? [orderRow] : []),
    ...(event.products.length > 0
      ? [
          {
            label: t("conversions.events.detail.products"),
            value: (
              <ul className="flex flex-col gap-0.5">
                {event.products.map((product, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the lines of an order are fixed, and one product id can repeat
                  <li key={`${product.id}-${index}`}>
                    {t("conversions.events.detail.productLine", {
                      id: product.id,
                      quantity: product.quantity,
                      price: event.currency
                        ? format.number(product.itemPrice, {
                            style: "currency",
                            currency: event.currency,
                          })
                        : product.itemPrice,
                    })}
                  </li>
                ))}
              </ul>
            ),
          },
        ]
      : []),
    {
      label: t("conversions.events.detail.happened"),
      value: dateTime(event.occurredAt),
    },
  ]
  return (
    <Section title={t(receivedTitleKey[event.platform])}>
      <Rows rows={rows} />
    </Section>
  )
}

export function CustomerSection({ event }: EventProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const customer = useCustomerLabels(event)
  return (
    <Section title={t("conversions.events.columns.customer")}>
      <Rows
        rows={[
          {
            label: t("conversions.events.detail.name"),
            value: event.conversationId ? (
              <Link
                className="text-primary underline"
                href={`/space/${workspaceId}/inbox?conversationId=${event.conversationId}`}
                prefetch={false}
                target="_blank"
              >
                {customer.name}
              </Link>
            ) : (
              customer.name
            ),
          },
          ...(event.customer.matchedAs
            ? [
                {
                  label: t("conversions.events.detail.matchedAs"),
                  value: t(matchedByLabelKey[event.customer.matchedAs]),
                },
              ]
            : []),
        ]}
      />
    </Section>
  )
}

/** The rule, flow, import file, member or API that produced the event. */
export function OriginSection({ event }: EventProps) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const source = useSourceLabels(event)
  const destination = useDestinationLabel(event)
  const fileRow =
    event.importId && event.importRow !== null
      ? [
          source.detail,
          t("conversions.events.detail.importRow", { row: event.importRow }),
        ]
          .filter(Boolean)
          .join(" · ")
      : source.detail
  const detail = event.flowId ? (
    <Link
      className="text-primary underline"
      href={`/space/${workspaceId}/flows/${event.flowId}`}
    >
      {source.detail ?? t("conversions.events.detail.openFlow")}
    </Link>
  ) : (
    fileRow
  )
  return (
    <Section title={t("conversions.events.detail.origin")}>
      <Rows
        rows={[
          { label: t("conversions.events.columns.source"), value: source.kind },
          ...(detail
            ? [{ label: t("conversions.events.detail.from"), value: detail }]
            : []),
          {
            label: t("conversions.events.detail.destination"),
            value: destination,
          },
        ]}
      />
    </Section>
  )
}

/** Created, then the attempts, then how it ended; a resend links to the event it copies. */
export function TimelineSection({
  event,
  onOpenEvent,
}: EventProps & { onOpenEvent: (eventId: string) => void }) {
  const t = useTranslations()
  const dateTime = useDateTime()
  const steps = [
    {
      key: "created",
      label: t("conversions.events.detail.timeline.created"),
      at: event.createdAt,
    },
    ...(event.attempts > 0
      ? [
          {
            key: "attempts",
            label: t("conversions.events.detail.timeline.attempts", {
              count: event.attempts,
            }),
            at: null,
          },
        ]
      : []),
    {
      key: "result",
      label: eventStatusLabel(t, event),
      at: event.sentAt,
    },
  ]
  return (
    <Section title={t("conversions.events.detail.timeline.title")}>
      <ol className="flex flex-col gap-1.5 border-s ps-4 text-sm">
        {steps.map((step) => (
          <li className="flex flex-wrap justify-between gap-2" key={step.key}>
            <span>{step.label}</span>
            {step.at ? (
              <span className="text-muted-foreground">{dateTime(step.at)}</span>
            ) : null}
          </li>
        ))}
      </ol>
      {event.resendOfId ? (
        <Button
          className="w-fit"
          onClick={() => event.resendOfId && onOpenEvent(event.resendOfId)}
          size="sm"
          type="button"
          variant="link"
        >
          {t("conversions.events.detail.timeline.resentFrom")}
        </Button>
      ) : null}
      {event.resentAs.map((copyId) => (
        <Button
          className="w-fit"
          key={copyId}
          onClick={() => onOpenEvent(copyId)}
          size="sm"
          type="button"
          variant="link"
        >
          {t("conversions.events.detail.timeline.resentAs", { id: copyId })}
        </Button>
      ))}
    </Section>
  )
}

/** For support only: the ids behind the event, collapsed by default. */
export function TechnicalSection({ event }: EventProps) {
  const t = useTranslations()
  return (
    <Collapsible>
      <CollapsibleTrigger
        render={
          <Button className="px-0" type="button" variant="ghost">
            {t("conversions.drawer.technical.title")}
            <ChevronDownIcon aria-hidden="true" />
          </Button>
        }
      />
      <CollapsibleContent className="pt-2">
        <Rows
          rows={[
            {
              label: t("conversions.events.detail.technical.eventName"),
              value: event.eventName,
            },
            {
              label: t("conversions.events.detail.technical.eventId"),
              value: <span className="font-mono">{event.id}</span>,
            },
            {
              label: t("conversions.events.detail.technical.destinationKey"),
              value: <span className="font-mono">{event.destination.key}</span>,
            },
            ...(event.attempts > 0
              ? [
                  {
                    label: t("conversions.events.detail.technical.attempts"),
                    value: event.attempts,
                  },
                ]
              : []),
            ...(event.errorCode
              ? [
                  {
                    label: t("conversions.events.detail.technical.errorCode"),
                    value: <span className="font-mono">{event.errorCode}</span>,
                  },
                ]
              : []),
          ]}
        />
      </CollapsibleContent>
    </Collapsible>
  )
}
