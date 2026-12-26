"use client"

import {
  type AdsAttentionKind,
  type AdsAttentionTransition,
  type AdvertisingNetwork,
  adsAttentionConditionValueSchema,
} from "@chatbotx.io/database/partials"
import { useFormatter, useTranslations } from "next-intl"
import { useWatch } from "react-hook-form"

const eventLabelKeys = {
  opened: "webhooks.adsAttention.events.opened",
  resolved: "webhooks.adsAttention.events.resolved",
} as const satisfies Record<AdsAttentionTransition, string>

const networkLabelKeys = {
  meta: "webhooks.adsAttention.networks.meta",
  google: "webhooks.adsAttention.networks.google",
  tiktok: "webhooks.adsAttention.networks.tiktok",
} as const satisfies Record<AdvertisingNetwork, string>

const kindLabelKeys = {
  accountUnavailable: "webhooks.adsAttention.kinds.accountUnavailable",
  billingWarning: "webhooks.adsAttention.kinds.billingWarning",
  paymentBlocker: "webhooks.adsAttention.kinds.paymentBlocker",
  rejected: "webhooks.adsAttention.kinds.rejected",
  deliveryIssue: "webhooks.adsAttention.kinds.deliveryIssue",
  reconnect: "webhooks.adsAttention.kinds.reconnect",
  syncFailing: "webhooks.adsAttention.kinds.syncFailing",
} as const satisfies Record<AdsAttentionKind, string>

/**
 * The `adsAttention` condition of a webhook, read only: it is created and
 * changed through the API (`webhooks.create` / `webhooks.update`). The form
 * keeps its value untouched on save; the card's remove button removes it.
 */
export function AdsAttentionConditionSummary({
  parentName,
}: {
  parentName: string
}) {
  const t = useTranslations()
  const format = useFormatter()
  const rawValue: unknown = useWatch({ name: `${parentName}.value` })
  const parsed = adsAttentionConditionValueSchema.safeParse(rawValue)
  if (!parsed.success) {
    return (
      <p className="text-destructive text-sm">
        {t("webhooks.adsAttention.invalid")}
      </p>
    )
  }
  const value = parsed.data
  const rows = [
    {
      label: t("webhooks.adsAttention.events.label"),
      text: format.list(value.events.map((event) => t(eventLabelKeys[event]))),
    },
    {
      label: t("webhooks.adsAttention.networks.label"),
      text:
        value.networkScope === "all"
          ? t("webhooks.adsAttention.networks.all")
          : format.list(
              value.networks.map((network) => t(networkLabelKeys[network])),
            ),
    },
    {
      label: t("webhooks.adsAttention.accounts.label"),
      text:
        value.accountScope === "all"
          ? t("webhooks.adsAttention.accounts.all")
          : format.list(
              value.accounts.map(
                (account) =>
                  `${t(networkLabelKeys[account.network])} ${account.adAccountId}`,
              ),
            ),
    },
    {
      label: t("webhooks.adsAttention.kinds.label"),
      text:
        value.kindScope === "all"
          ? t("webhooks.adsAttention.kinds.all")
          : format.list(value.kinds.map((kind) => t(kindLabelKeys[kind]))),
    },
  ]
  return (
    <div className="flex flex-col gap-3">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
        {rows.map((row) => (
          <div className="contents" key={row.label}>
            <dt className="text-muted-foreground">{row.label}</dt>
            <dd className="break-words font-medium">{row.text}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground text-xs">
        {t("webhooks.adsAttention.readOnly")}
      </p>
    </div>
  )
}
