"use client"

import type { AIAgentModel, WorkspaceModel } from "@chatbotx.io/database/types"
import { DataTable } from "@chatbotx.io/ui/components/data-table/data-table"
import { DataTableToolbar } from "@chatbotx.io/ui/components/data-table/data-table-toolbar"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { useDataTable } from "@chatbotx.io/ui/hooks/use-data-table"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { use, useMemo, useState } from "react"
import { DeleteAIAgentsDialog } from "@/features/ai-agents/delete-ai-agent"
import { useInvalidateAIAgents } from "@/features/ai-agents/hooks/use-ai-agents"
import type { listAIAgents } from "@/features/ai-agents/queries"
import { UpdateAIAgentDialog } from "@/features/ai-agents/update-ai-agent"
import type { AiPlatformStatusResource } from "@/features/ai-platform/schema/public"
import type { listIntegrationOpenaiCompatible } from "@/features/integration-openai-compatible/queries"
import { TemplateLockedList } from "@/features/templates/components/lock-context"
import type { AIAgentActionOptions } from "./components/ai-actions-field"
import { BotReplyDelayDialog } from "./components/bot-reply-delay-dialog"
import { ChangeDefault } from "./components/change-default"
import { CreateAIAgentDialog } from "./create-ai-agent"
import {
  type AIAgentDataTableRowAction,
  getAIAgentsColumns,
} from "./table-columns"

type AIAgentsTableProps = {
  workspaceId: string
  promises: Promise<
    [
      Awaited<ReturnType<typeof listAIAgents>>,
      Awaited<ReturnType<typeof listIntegrationOpenaiCompatible>>,
      AiPlatformStatusResource,
      Pick<WorkspaceModel, "smartResponseDelaySeconds"> & { token?: never },
      AIAgentActionOptions,
    ]
  >
}

export function AIAgentsTable({ workspaceId, promises }: AIAgentsTableProps) {
  const [
    { data, pageCount },
    openaiCompatibleIntegrations,
    aiPlatform,
    workspace,
    actionOptions,
  ] = use(promises)

  const t = useTranslations()
  const router = useRouter()
  const invalidateAIAgents = useInvalidateAIAgents()

  const [rowAction, setRowAction] =
    useState<AIAgentDataTableRowAction<AIAgentModel> | null>(null)

  const columns = useMemo(
    () =>
      getAIAgentsColumns({
        setRowAction,
        t,
      }),
    [t],
  )

  const { table } = useDataTable({
    data,
    columns,
    pageCount,
    initialState: {
      sorting: [{ id: "createdAt", desc: true }],
      columnPinning: { right: ["actions"] },
    },
    getRowId: (originalRow: AIAgentModel) => originalRow.id,
    shallow: false,
    clearOnDefault: true,
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-bold text-xl">{t("aiAgent.name")}</CardTitle>
        <CardDescription>{t("aiAgent.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <TemplateLockedList
          resourceKind="aiAgent"
          rows={data}
          workspaceId={workspaceId}
        >
          <DataTable table={table}>
            <DataTableToolbar table={table}>
              <CreateAIAgentDialog
                actionOptions={actionOptions}
                aiPlatform={aiPlatform}
                onSuccess={() => {
                  router.refresh()
                  invalidateAIAgents()
                }}
                openaiCompatibleIntegrations={openaiCompatibleIntegrations}
                workspaceId={workspaceId}
              />
            </DataTableToolbar>
          </DataTable>
        </TemplateLockedList>

        <DeleteAIAgentsDialog
          agents={rowAction?.row.original ? [rowAction?.row.original] : []}
          onOpenChange={() => setRowAction(null)}
          onSuccess={() => {
            rowAction?.row.toggleSelected(false)
            router.refresh()
            invalidateAIAgents()
          }}
          open={rowAction?.variant === "delete"}
          showTrigger={false}
          workspaceId={workspaceId}
        />

        <UpdateAIAgentDialog
          actionOptions={actionOptions}
          agent={rowAction?.row.original || null}
          aiPlatform={aiPlatform}
          onOpenChange={() => setRowAction(null)}
          onSuccess={() => {
            router.refresh()
            invalidateAIAgents()
          }}
          open={rowAction?.variant === "update"}
          openaiCompatibleIntegrations={openaiCompatibleIntegrations}
          workspaceId={workspaceId}
        />

        <ChangeDefault
          aiAgent={rowAction?.row.original || null}
          onOpenChange={() => setRowAction(null)}
          onSuccess={() => {
            router.refresh()
            invalidateAIAgents()
          }}
          open={rowAction?.variant === "toggleDefault"}
        />

        <BotReplyDelayDialog
          onOpenChange={() => setRowAction(null)}
          onSuccess={() => {
            router.refresh()
          }}
          open={rowAction?.variant === "botReplyDelay"}
          smartResponseDelaySeconds={workspace.smartResponseDelaySeconds}
          workspaceId={workspaceId}
        />
      </CardContent>
    </Card>
  )
}
