import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { TiktokPersonalManage } from "@/features/integration-tiktok-personal/tiktok-personal-manage"
import { requireVisibleChannel } from "@/lib/workspace/require-visible-channel"
import { resolveChannelCreatable } from "@/lib/workspace/resolve-channel-creatable"

export default async function SettingChannelTiktokPersonalPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  await requireVisibleChannel(workspaceId, "tiktokPersonal")
  const canCreate = await resolveChannelCreatable(workspaceId, "tiktokPersonal")

  return (
    <TiktokPersonalManage canCreate={canCreate} workspaceId={workspaceId} />
  )
}
