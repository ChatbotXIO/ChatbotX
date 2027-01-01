import { notFound } from "next/navigation"
import { CreateAutomatedResponseForm } from "@/features/automated-response/create-automated-response-form"
import { KeywordsCard } from "@/features/automated-response/keywords-card"
import { withWorkspaceIdSchema } from "@/features/workspaces/schema/resource"

export default async function CreateAutomatedResponePage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>
  searchParams: Promise<{ folderId: string | null }>
}) {
  const { data } = withWorkspaceIdSchema.safeParse(await params)
  if (!data) {
    return notFound()
  }

  const { folderId } = await searchParams

  return (
    <KeywordsCard activeType="inbound">
      <CreateAutomatedResponseForm
        basePath="automated-responses"
        folderId={folderId}
        type="inbound"
        workspaceId={data.workspaceId}
      />
    </KeywordsCard>
  )
}
