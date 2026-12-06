"use client"

import type { ConversionEventDetail } from "@chatbotx.io/business"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import { useWorkspaceId } from "@/hooks/routing"
import { useConversionEvent } from "../hooks/use-conversions"
import { useDestinationLabel } from "../hooks/use-event-labels"
import { disabledReasonFor } from "../lib/access"
import { conversionsDestinationPath } from "../lib/destination-path"
import { eventFailureLabel, eventTitle } from "../lib/event-display"
import { isEventNotFound } from "../lib/event-errors"
import { useConversionsAccess } from "./conversions-access-provider"
import { ConversionsDrawer } from "./conversions-drawer"
import { EventActions } from "./event-actions"
import {
  CustomerSection,
  OriginSection,
  ReceivedSection,
  TechnicalSection,
  TimelineSection,
} from "./event-detail-sections"
import { EventStatus } from "./event-status"

type EventDetailDrawerProps = {
  eventId: string
  onClose: () => void
  /** Opens another event in this drawer (the original of a resend, or its copy). */
  onOpenEvent: (eventId: string) => void
}

/** Why the event did not go out, with the one thing to do about it that is not Retry or a resend. */
function FailureBlock({ event }: { event: ConversionEventDetail }) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const access = useConversionsAccess()
  const reason = eventFailureLabel(t, event)
  const adminReason = disabledReasonFor(access, "admin")
  if (!reason) {
    return null
  }
  const needsReconnect = event.failure?.code === "notConnected"
  return (
    <div
      className="flex flex-col items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
      role="status"
    >
      <p>{reason}</p>
      {needsReconnect && event.platform === "meta" ? (
        <Button
          disabled={adminReason !== null}
          nativeButton={false}
          render={
            <Link
              href={conversionsDestinationPath(
                workspaceId,
                event.destination.key,
                { step: "connect" },
              )}
            />
          }
          size="sm"
        >
          {t("conversions.fix.reconnect")}
        </Button>
      ) : null}
    </div>
  )
}

/** ChatbotX excludes test sends from its statistics; Meta may use them for ad measurement; the fix for "I did not mean to test" lives on the destination (Turn off test mode). */
function TestNotice({ event }: { event: ConversionEventDetail }) {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  return (
    <div className="flex flex-col items-start gap-2 rounded-lg border p-3 text-sm">
      <p>{t("conversions.events.detail.testNotice")}</p>
      <Button
        nativeButton={false}
        render={
          <Link
            href={conversionsDestinationPath(
              workspaceId,
              event.destination.key,
            )}
          />
        }
        size="sm"
        variant="outline"
      >
        {t("conversions.events.detail.checkTestMode")}
      </Button>
    </div>
  )
}

/** Where the event went: the drawer's subtitle. */
function DestinationSubtitle({ event }: { event: ConversionEventDetail }) {
  const label = useDestinationLabel(event)
  return <>{label}</>
}

/** One event in full: what the platform got, for whom, from where, and what to do when it failed. */
export function EventDetailDrawer({
  eventId,
  onClose,
  onOpenEvent,
}: EventDetailDrawerProps) {
  const t = useTranslations()
  const format = useFormatter()
  const query = useConversionEvent(eventId, onClose)
  const event = query.data

  return (
    <ConversionsDrawer
      description={
        event ? (
          <DestinationSubtitle event={event} />
        ) : (
          t("conversions.events.columns.event")
        )
      }
      errorTitle={t("conversions.events.columns.event")}
      isNotFound={isEventNotFound(query.error)}
      isPending={query.isPending}
      isUnavailable={query.isError}
      onClose={onClose}
      onRetry={() => query.refetch()}
      title={
        <>
          {event
            ? eventTitle(t, format, event)
            : t("conversions.events.columns.event")}
          {event?.isTest ? (
            <Badge variant="outline">{t("conversions.events.test")}</Badge>
          ) : null}
        </>
      }
      titleClassName="flex flex-wrap items-center gap-2"
    >
      {event ? (
        <>
          <EventStatus event={event} showReason={false} />
          <FailureBlock event={event} />
          {event.isTest ? <TestNotice event={event} /> : null}
          <ReceivedSection event={event} />
          <CustomerSection event={event} />
          <OriginSection event={event} />
          <TimelineSection event={event} onOpenEvent={onOpenEvent} />
          <EventActions event={event} onOpenEvent={onOpenEvent} />
          <TechnicalSection event={event} />
        </>
      ) : null}
    </ConversionsDrawer>
  )
}
