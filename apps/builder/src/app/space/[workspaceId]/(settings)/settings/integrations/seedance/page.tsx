import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { findIntegrationSeedance } from "@/features/integration-seedance/queries"
import { SeedanceConnect } from "@/features/integration-seedance/seedance-connect"

export default async function SettingsIntegrationSeedancePage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const promises = Promise.all([findIntegrationSeedance({ workspaceId })])

  return <SeedanceConnect promises={promises} />
}
