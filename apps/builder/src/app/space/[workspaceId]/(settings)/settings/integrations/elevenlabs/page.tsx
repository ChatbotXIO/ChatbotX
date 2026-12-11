import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { ElevenLabsConnect } from "@/features/integration-elevenlabs/elevenlabs-connect"
import { findIntegrationElevenLabs } from "@/features/integration-elevenlabs/queries"

export default async function SettingsIntegrationElevenLabsPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  const promises = Promise.all([findIntegrationElevenLabs({ workspaceId })])

  return <ElevenLabsConnect promises={promises} />
}
