"use client"

import {
  type MessagesConditionInboxScope,
  messagesConditionInboxScopes,
  type WebhookMessageEvent,
  webhookMessageEvents,
} from "@chatbotx.io/database/partials"
import { MultiSelectField } from "@chatbotx.io/ui/components/form/multi-select-field"
import { RadioGroupField } from "@chatbotx.io/ui/components/form/radio-group-field"
import { inboxStatuses } from "@chatbotx.io/utils/conversation"
import { useFormatter, useTranslations } from "next-intl"
import { useEffect, useMemo } from "react"
import { useFormContext, useWatch } from "react-hook-form"
import z from "zod"
import { INBOX_ICON_CONFIG } from "@/features/inboxes/components/inbox-icon"
import { useInboxPicker } from "@/features/inboxes/hooks/use-inbox-picker"
import { useInboxListState } from "@/features/inboxes/provider/inbox-hook"
import { channelsReporting, type ReceiptKind } from "./lib/message-receipts"

const eventLabelKeys = {
  received: "webhooks.messages.events.received",
  sent: "webhooks.messages.events.sent",
  read: "webhooks.messages.events.read",
  failed: "webhooks.messages.events.failed",
} as const satisfies Record<WebhookMessageEvent, string>

/** The events that depend on what the channel reports back. */
const receiptHintKeys = {
  read: {
    some: "webhooks.messages.receipts.read.some",
    none: "webhooks.messages.receipts.read.none",
  },
  failed: {
    some: "webhooks.messages.receipts.failed.some",
    none: "webhooks.messages.receipts.failed.none",
  },
} as const satisfies Record<ReceiptKind, { some: string; none: string }>

const eventsSchema = z.array(webhookMessageEvents)
const idsSchema = z.array(z.string())

/**
 * The body of the Messages condition card: which message events a webhook gets
 * and from which inboxes. The scope is explicit: "all inboxes" follows inboxes
 * connected later, "only selected inboxes" never does.
 */
export function MessagesConditionEditor({
  parentName,
}: {
  parentName: string
}) {
  const t = useTranslations()
  const format = useFormatter()
  const { setValue, trigger } = useFormContext()
  const { inboxes, status } = useInboxListState()

  const idsName = `${parentName}.value.inboxIds`
  const events =
    eventsSchema.safeParse(useWatch({ name: `${parentName}.value.events` }))
      .data ?? []
  const scope: MessagesConditionInboxScope =
    messagesConditionInboxScopes.safeParse(
      useWatch({ name: `${parentName}.value.inboxScope` }),
    ).data ?? messagesConditionInboxScopes.enum.all
  const chosenIds = idsSchema.safeParse(useWatch({ name: idsName })).data ?? []
  const isSelectedScope = scope === messagesConditionInboxScopes.enum.selected

  // "All inboxes" carries no ids (the schema refuses them): leaving "only
  // selected" drops the list.
  useEffect(() => {
    if (!isSelectedScope && chosenIds.length > 0) {
      setValue(idsName, [], { shouldValidate: true })
    }
  }, [isSelectedScope, chosenIds.length, idsName, setValue])

  // Switching to "only selected" with nothing chosen shows the field error at once.
  useEffect(() => {
    if (isSelectedScope && chosenIds.length === 0) {
      trigger(idsName)
    }
  }, [isSelectedScope, chosenIds.length, idsName, trigger])

  const chosenKey = chosenIds.join(",")
  const connected = useMemo(
    () =>
      inboxes.filter((inbox) => inbox.status === inboxStatuses.enum.connected),
    [inboxes],
  )
  // Every connected inbox, plus the already-chosen ones that were disconnected
  // since, so editing never silently drops them.
  const candidates = useMemo(() => {
    const chosen = new Set(chosenKey ? chosenKey.split(",") : [])
    return inboxes.filter(
      (inbox) =>
        inbox.status === inboxStatuses.enum.connected || chosen.has(inbox.id),
    )
  }, [inboxes, chosenKey])
  const picker = useInboxPicker({
    inboxes: candidates,
    chosenIds,
    unknownLabel:
      status === "success" ? t("webhooks.messages.inboxes.removed") : "…",
  })

  const scopeChannels = (
    isSelectedScope
      ? candidates.filter((inbox) => chosenIds.includes(inbox.id))
      : connected
  ).map((inbox) => inbox.channel)

  const eventLabels = events.map((event) => t(eventLabelKeys[event]))
  const summaryValues = {
    events: format.list(eventLabels, { type: "conjunction" }),
    count: chosenIds.length,
  }

  return (
    <div className="flex flex-col gap-4">
      <MultiSelectField
        label={t("webhooks.messages.events.label")}
        name={`${parentName}.value.events`}
        options={webhookMessageEvents.options.map((event) => ({
          label: t(eventLabelKeys[event]),
          value: event,
        }))}
        placeholder={t("webhooks.messages.events.placeholder")}
        required={true}
      />

      <RadioGroupField
        label={t("webhooks.messages.inboxes.label")}
        name={`${parentName}.value.inboxScope`}
        options={[
          {
            value: messagesConditionInboxScopes.enum.all,
            label: t("webhooks.messages.inboxes.all"),
            description: t("webhooks.messages.inboxes.allHint"),
          },
          {
            value: messagesConditionInboxScopes.enum.selected,
            label: t("webhooks.messages.inboxes.selected"),
            description: t("webhooks.messages.inboxes.selectedHint"),
          },
        ]}
        required={true}
      />

      {isSelectedScope ? (
        <MultiSelectField
          name={idsName}
          placeholder={t("webhooks.messages.inboxes.placeholder")}
          {...picker}
        />
      ) : null}

      <ul className="flex flex-col gap-1 text-muted-foreground text-xs">
        {(Object.keys(receiptHintKeys) as ReceiptKind[])
          .filter((kind) => events.includes(kind))
          .map((kind) => {
            const reporting = channelsReporting(kind, scopeChannels)
            return (
              <li key={kind}>
                {reporting.length > 0
                  ? t(receiptHintKeys[kind].some, {
                      channels: format.list(
                        reporting.map((channel) =>
                          t(INBOX_ICON_CONFIG[channel].defaultLabelKey),
                        ),
                        { type: "conjunction" },
                      ),
                    })
                  : t(receiptHintKeys[kind].none)}
              </li>
            )
          })}
      </ul>

      {events.length > 0 && (!isSelectedScope || chosenIds.length > 0) ? (
        <p
          aria-live="polite"
          className="rounded-md bg-muted px-3 py-2 text-sm"
          data-testid="messages-condition-summary"
        >
          {isSelectedScope
            ? t("webhooks.messages.summary.selected", summaryValues)
            : t("webhooks.messages.summary.all", summaryValues)}
        </p>
      ) : null}
    </div>
  )
}
