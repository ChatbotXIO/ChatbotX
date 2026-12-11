"use client"

import type {
  OrderMessageTemplate,
  OrderMessageTemplates,
} from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { updateOrderMessageTemplatesAction } from "../../actions/update-order-message-templates.action"
import { WhatsappInboxTemplate } from "./whatsapp-order-templates"
import { ZaloInboxTemplate } from "./zalo-zns-order-templates"

type InboxOption = { id: string; name: string }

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
 * The templates a member's order is confirmed with, per channel inbox. An
 * inbox left empty gets the confirmation text, as before.
 */
export function OrderMessageTemplatesForm({
  workspaceId,
  templates,
  whatsappInboxes,
  zaloInboxes,
  znsEnabled,
}: {
  workspaceId: string
  templates: OrderMessageTemplates
  whatsappInboxes: InboxOption[]
  zaloInboxes: InboxOption[]
  /** The platform's ZNS switch (`/admin/platform-features`). */
  znsEnabled: boolean
}) {
  const t = useTranslations("ecommerceSettings.orderMessages")
  const router = useRouter()
  const [value, setValue] = useState<OrderMessageTemplates>(templates)
  const save = useAction(
    updateOrderMessageTemplatesAction.bind(null, workspaceId),
    {
      onSuccess: () => {
        toast.success(t("saved"))
        router.refresh()
      },
      onError: ({ error }) => {
        toast.error(error.serverError ?? t("saveFailed"))
      },
    },
  )

  const setEntry =
    (channel: Channel, inboxId: string) =>
    (entry: OrderMessageTemplate | undefined) =>
      setValue((current) => ({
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
      {znsEnabled ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("zaloTitle")}</CardTitle>
            <CardDescription>{t("zaloDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {zaloInboxes.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {t("noZaloInboxes")}
              </p>
            ) : null}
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
      <div className="sticky bottom-0 flex justify-end bg-background/80 py-3 backdrop-blur">
        <Button
          disabled={save.isPending}
          onClick={() => save.execute(value)}
          type="button"
        >
          {save.isPending ? (
            <Loader2Icon className="size-4 animate-spin" />
          ) : null}
          {t("save")}
        </Button>
      </div>
    </div>
  )
}
