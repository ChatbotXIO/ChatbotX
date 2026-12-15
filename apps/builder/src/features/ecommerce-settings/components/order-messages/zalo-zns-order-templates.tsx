"use client"

import type { OrderMessageTemplate } from "@chatbotx.io/database/partials"
import { Alert, AlertDescription } from "@chatbotx.io/ui/components/ui/alert"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { useQuery } from "@tanstack/react-query"
import { useTranslations } from "next-intl"
import { useEffect, useMemo } from "react"
import {
  getZnsTemplateAction,
  listZnsTemplatesAction,
} from "../../actions/zns-templates.action"
import {
  InboxTemplateEditor,
  type TemplateChoice,
} from "./inbox-template-editor"

/** Default order details for ZNS parameter names Zalo's sample templates use. */
const SUGGESTED_FIELDS: Record<string, OrderMessageTemplate["params"][string]> =
  {
    order_code: { field: "orderNumber" },
    order_id: { field: "orderNumber" },
    customer_name: { field: "customerName" },
    phone_number: { field: "customerPhone" },
    price: { field: "total" },
    total: { field: "total" },
    payment_status: { field: "paymentStatus" },
    payment: { field: "paymentMethod" },
    address: { field: "shippingAddress" },
    order_date: { field: "orderDate" },
    date: { field: "orderDate" },
    product_name: { field: "itemsSummary" },
  }

/** One Zalo Official Account: its approved ZNS templates and their parameters. */
export function ZaloInboxTemplate({
  workspaceId,
  inbox,
  value,
  onChange,
}: {
  workspaceId: string
  inbox: { id: string; name: string }
  value: OrderMessageTemplate | undefined
  onChange: (value: OrderMessageTemplate | undefined) => void
}) {
  const t = useTranslations("ecommerceSettings.orderMessages")
  const templates = useQuery({
    queryKey: ["zns-templates", workspaceId, inbox.id],
    queryFn: async () => {
      const result = await listZnsTemplatesAction(workspaceId, {
        inboxId: inbox.id,
      })
      return result?.data ?? null
    },
  })
  const permissionDenied = templates.data?.permission === "denied"
  const templateList =
    templates.data?.permission === "granted" ? templates.data.templates : []
  const templateId = value?.templateId
  const detail = useQuery({
    queryKey: ["zns-template", workspaceId, inbox.id, templateId],
    enabled: Boolean(templateId) && !permissionDenied,
    queryFn: async () => {
      const result = await getZnsTemplateAction(workspaceId, {
        inboxId: inbox.id,
        templateId: templateId ?? "",
      })
      return result?.data ?? null
    },
  })

  const choices = useMemo<TemplateChoice[]>(
    () =>
      templateList.map((template) => ({
        id: template.templateId,
        label: template.name,
        parameters:
          detail.data?.templateId === template.templateId
            ? detail.data.parameters.map((parameter) => ({
                key: parameter.name,
                label: parameter.required
                  ? `${parameter.name} *`
                  : parameter.name,
              }))
            : [],
      })),
    [templateList, detail.data],
  )

  // A template just picked starts with every parameter filled: a known name
  // gets its order detail, the rest the order number.
  useEffect(() => {
    if (
      value &&
      detail.data?.templateId === value.templateId &&
      Object.keys(value.params).length === 0 &&
      detail.data.parameters.length > 0
    ) {
      onChange({
        ...value,
        params: Object.fromEntries(
          detail.data.parameters.map((parameter) => [
            parameter.name,
            SUGGESTED_FIELDS[parameter.name] ?? { field: "orderNumber" },
          ]),
        ),
      })
    }
  }, [detail.data, value, onChange])

  const tag =
    detail.data && detail.data.templateId === templateId
      ? detail.data.tag
      : null

  return (
    <InboxTemplateEditor
      badge={
        permissionDenied ? (
          <Badge variant="destructive">{t("znsNoPermission")}</Badge>
        ) : null
      }
      choices={choices}
      disabled={permissionDenied}
      inboxName={inbox.name}
      isLoading={templates.isLoading || detail.isLoading}
      notice={<ZnsNotice permissionDenied={permissionDenied} tag={tag} />}
      onChange={onChange}
      value={value}
    />
  )
}

/**
 * Why the OA's picker is locked, or the chosen template's Zalo tag with a
 * warning when it is not Tag 1: since 15/10/2026 Zalo sends Tag 2 and Tag 3
 * only from 7:00 to 22:00, and the customer gets the text outside those hours.
 */
function ZnsNotice({
  permissionDenied,
  tag,
}: {
  permissionDenied: boolean
  tag: "transaction" | "customerCare" | "promotion" | null
}) {
  const t = useTranslations("ecommerceSettings.orderMessages")
  if (permissionDenied) {
    return (
      <p className="text-muted-foreground text-sm">
        {t("znsPermissionDenied")}
      </p>
    )
  }
  if (!tag) {
    return null
  }
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Badge variant="secondary">{t(`znsTag.${tag}`)}</Badge>
      </div>
      {tag === "transaction" ? null : (
        <Alert>
          <AlertDescription>{t("znsTagHoursWarning")}</AlertDescription>
        </Alert>
      )}
    </div>
  )
}
