import { folderTypes } from "@chatbotx.io/database/partials"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import type { SearchParams } from "nuqs/server"
import { Suspense } from "react"
import SharedFolderSlot from "@/features/folders/shared-folder-slot"
import { getWebhooks } from "@/features/webhooks/queries"
import { getWebhooksSearchParamsCache } from "@/features/webhooks/schema/get-webhook-schema"
import { WebhooksTable } from "@/features/webhooks/webhooks-table"
import { WebhooksTabs } from "@/features/webhooks/webhooks-tabs"

export default async function WebhooksPage(props: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<SearchParams>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const searchParams = await props.searchParams
  const search = getWebhooksSearchParamsCache.parse(searchParams)
  const t = await getTranslations()

  const promises = Promise.all([
    getWebhooks({
      ...search,
      workspaceId,
    }),
  ])

  return (
    <div className="space-y-6">
      <WebhooksTabs active="outbound" />
      <Card pageFrame>
        <CardHeader>
          <CardTitle className="font-bold text-xl">
            {t("webhooks.title")}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <SharedFolderSlot
            folderType={folderTypes.enum.webhook}
            searchParams={props.searchParams}
            workspaceId={workspaceId}
          />
          <Suspense>
            <WebhooksTable
              folderId={search.folderId}
              promises={promises}
              workspaceId={workspaceId}
            />
          </Suspense>
        </CardContent>
      </Card>
    </div>
  )
}
