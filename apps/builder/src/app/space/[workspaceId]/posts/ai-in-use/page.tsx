import { getIdFromParams } from "@chatbotx.io/utils"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { AiInUsePanel } from "@/features/social-posts-ai/components/ai-in-use-sheet"

export default async function AiInUsePage(props: {
  params: Promise<{ workspaceId: string }>
}) {
  const workspaceId = getIdFromParams(await props.params, "workspaceId")
  if (!workspaceId) {
    return notFound()
  }
  const t = await getTranslations("socialPostsAi.aiInUse")
  return (
    <section className="space-y-4">
      <header className="space-y-1">
        <h1 className="font-bold text-[22px] tracking-tight">{t("title")}</h1>
        <p className="text-[13px] text-muted-foreground">{t("intro")}</p>
      </header>
      <AiInUsePanel workspaceId={workspaceId} />
    </section>
  )
}
