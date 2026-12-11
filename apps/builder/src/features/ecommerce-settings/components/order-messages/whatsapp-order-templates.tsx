"use client"

import type { OrderMessageTemplate } from "@chatbotx.io/database/partials"
import {
  describeWaTemplateParameters,
  type TemplateComponent,
} from "@chatbotx.io/flow-config"
import { useQuery } from "@tanstack/react-query"
import { useMemo } from "react"
import { orpc } from "@/lib/orpc/query"
import {
  InboxTemplateEditor,
  type TemplateChoice,
} from "./inbox-template-editor"

/** WhatsApp only delivers approved templates. */
const APPROVED_TEMPLATE_STATUS = "APPROVED"

/** One WhatsApp number: its approved templates, each with the keys it takes. */
export function WhatsappInboxTemplate({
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
  const { data: templates = [], isLoading } = useQuery(
    orpc.whatsappMessageTemplateAPIs.listWhatsappMessageTemplatesInternalAPI.queryOptions(
      {
        input: {
          workspaceId,
          inboxId: inbox.id,
          status: APPROVED_TEMPLATE_STATUS,
        },
      },
    ),
  )
  const choices = useMemo<TemplateChoice[]>(
    () =>
      templates.map((template) => ({
        id: template.id,
        label: `${template.name} (${template.language})`,
        parameters: describeWaTemplateParameters(
          (template.components ?? []) as TemplateComponent[],
        ).map((parameter) => ({
          key: parameter.key,
          label: parameter.placeholder
            ? `${parameter.key} ${parameter.placeholder}`
            : parameter.key,
        })),
      })),
    [templates],
  )

  return (
    <InboxTemplateEditor
      choices={choices}
      inboxName={inbox.name}
      isLoading={isLoading}
      onChange={onChange}
      value={value}
    />
  )
}
