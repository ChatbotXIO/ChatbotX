import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { ZaloPersonalManage } from "@/features/integration-zalo-personal/zalo-personal-manage"
import { requireVisibleChannel } from "@/lib/workspace/require-visible-channel"
import { resolveChannelCreatable } from "@/lib/workspace/resolve-channel-creatable"

export default async function SettingChannelZaloPersonalPage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }

  await requireVisibleChannel(workspaceId, "zaloPersonal")
  const canCreate = await resolveChannelCreatable(workspaceId, "zaloPersonal")

  return <ZaloPersonalManage canCreate={canCreate} workspaceId={workspaceId} />
}
