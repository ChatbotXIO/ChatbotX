import { listErrorLogs } from "@chatbotx.io/business/error-log"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import type { SearchParams } from "nuqs/server"
import { Suspense } from "react"
import { AppTab } from "@/components/app-tab"
import { ErrorLogsTable } from "@/features/error-logs/error-logs-table"
import { listErrorLogsSearchParamsCache } from "@/features/error-logs/schema/query"
import { assertCurrentUserCanAccessChatbot } from "@/lib/auth/utils"
import { resolveLeadConnectorName } from "@/lib/workspace/resolve-lead-connector-name"

export default async function ErrorLogsPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<SearchParams>
}) {
  const t = await getTranslations()

  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const searchParams = await props.searchParams
  const search = listErrorLogsSearchParamsCache.parse(searchParams)

  await assertCurrentUserCanAccessChatbot(workspaceId)

  const leadConnectorName = await resolveLeadConnectorName(workspaceId)
  const promises = Promise.all([
    listErrorLogs({
      ...search,
      workspaceId,
      leadConnectorName,
    }),
  ])

  return (
    <div className="flex flex-col gap-4">
      <AppTab
        tabs={[
          {
            label: t("flows.title"),
            href: `/space/${workspaceId}/flows`,
            isActive: false,
          },
          {
            label: t("tags.title"),
            href: `/space/${workspaceId}/tags`,
            isActive: false,
          },
          {
            label: t("customFields.title"),
            href: `/space/${workspaceId}/custom-fields`,
            isActive: false,
          },
          {
            label: t("emailTopics.title"),
            href: `/space/${workspaceId}/email-topics`,
            isActive: false,
          },
          {
            label: t("errorLogs.title"),
            href: `/space/${workspaceId}/error-logs`,
            isActive: true,
          },
        ]}
      />
      <Suspense>
        <ErrorLogsTable
          leadConnectorName={leadConnectorName}
          promises={promises}
          workspaceId={workspaceId}
        />
      </Suspense>
    </div>
  )
}
