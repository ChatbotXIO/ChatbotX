"use client"

import {
  messagesConditionInboxScopes,
  messagesConditionValueSchema,
  WEBHOOK_MESSAGES_CONDITION_TYPE,
} from "@chatbotx.io/database/partials"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { useTranslations } from "next-intl"
import { useInboxListState } from "@/features/inboxes/provider/inbox-hook"
import type { WebhookResource } from "./schema"

/** Which inboxes a webhook's Messages condition covers; nothing when it has none. */
export function WebhookInboxScopeCell({
  conditions,
}: {
  conditions: WebhookResource["conditions"]
}) {
  const t = useTranslations()
  const { inboxes, status } = useInboxListState()
  const condition = conditions?.find(
    (candidate) => candidate.type === WEBHOOK_MESSAGES_CONDITION_TYPE,
  )
  const value = messagesConditionValueSchema.safeParse(condition?.value).data
  if (!value) {
    return <span className="text-muted-foreground">-</span>
  }
  if (value.inboxScope === messagesConditionInboxScopes.enum.all) {
    return <span>{t("webhooks.list.allInboxes")}</span>
  }
  const names = value.inboxIds.map(
    (id) =>
      inboxes.find((inbox) => inbox.id === id)?.name ??
      // While the inbox list loads, a missing name is not a removed inbox.
      (status === "success" ? t("webhooks.messages.inboxes.removed") : "…"),
  )
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span>
            {t("webhooks.list.inboxCount", { count: value.inboxIds.length })}
          </span>
        }
      />
      <TooltipContent>
        <p className="max-w-xs break-words">{names.join(", ")}</p>
      </TooltipContent>
    </Tooltip>
  )
}
