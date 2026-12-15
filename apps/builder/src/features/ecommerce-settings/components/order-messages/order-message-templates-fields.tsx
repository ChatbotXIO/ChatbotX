"use client"

import type {
  OrderMessageTemplate,
  OrderMessageTemplates,
} from "@chatbotx.io/database/partials"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { useTranslations } from "next-intl"
import { WhatsappInboxTemplate } from "./whatsapp-order-templates"
import { ZaloInboxTemplate } from "./zalo-zns-order-templates"

export type InboxOption = { id: string; name: string }

type Channel = keyof OrderMessageTemplates

/** Drops the inboxes left without a template, so `{}` means "send the text". */
const withEntry = (
  entries: Record<string, OrderMessageTemplate> | undefined,
  inboxId: string,
  value: OrderMessageTemplate | undefined,
): Record<string, OrderMessageTemplate> => {
  const next = { ...entries }
  if (value) {
    next[inboxId] = value
  } else {
    delete next[inboxId]
  }
  return next
}

/**
 * The templates a member's order is confirmed with, per channel inbox: part
 * of the checkout's order confirmation (saved with it). An inbox left empty
 * gets the confirmation text, as before.
 */
export function OrderMessageTemplatesFields({
  workspaceId,
  value,
  onChange,
  whatsappInboxes,
  zaloInboxes,
}: {
  workspaceId: string
  value: OrderMessageTemplates
  onChange: (
    update: (current: OrderMessageTemplates) => OrderMessageTemplates,
  ) => void
  whatsappInboxes: InboxOption[]
  /** Shown when the workspace has a Zalo OA; Zalo itself says which may send ZNS. */
  zaloInboxes: InboxOption[]
}) {
  const t = useTranslations("ecommerceSettings.orderMessages")

  const setEntry =
    (channel: Channel, inboxId: string) =>
    (entry: OrderMessageTemplate | undefined) =>
      onChange((current) => ({
        ...current,
        [channel]: withEntry(current[channel], inboxId, entry),
      }))

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{t("whatsappTitle")}</CardTitle>
          <CardDescription>{t("whatsappDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {whatsappInboxes.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              {t("noWhatsappInboxes")}
            </p>
          ) : null}
          {whatsappInboxes.map((inbox) => (
            <WhatsappInboxTemplate
              inbox={inbox}
              key={inbox.id}
              onChange={setEntry("whatsapp", inbox.id)}
              value={value.whatsapp?.[inbox.id]}
              workspaceId={workspaceId}
            />
          ))}
        </CardContent>
      </Card>
      {zaloInboxes.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("zaloTitle")}</CardTitle>
            <CardDescription>{t("zaloDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {zaloInboxes.map((inbox) => (
              <ZaloInboxTemplate
                inbox={inbox}
                key={inbox.id}
                onChange={setEntry("zaloZns", inbox.id)}
                value={value.zaloZns?.[inbox.id]}
                workspaceId={workspaceId}
              />
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}
