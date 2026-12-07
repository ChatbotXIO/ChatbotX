import { resolveIntegrationCapiConnection } from "@chatbotx.io/business/meta-conversions/connection-state"
import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import Link from "next/link"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { findIntegrationInstagram } from "@/features/integration-instagram/queries"
import { CapiSettingsSummary } from "@/features/meta-conversions/components/capi-settings-summary"
import { withWorkspaceIdAndIdSchema } from "@/features/workspaces/schema/resource"

export default async function InstagramAdsPage(props: {
  params: Promise<{ workspaceId: string; id: string }>
}) {
  const { data } = withWorkspaceIdAndIdSchema.safeParse(await props.params)
  if (!data) {
    return notFound()
  }

  const [integrationInstagram, t] = await Promise.all([
    findIntegrationInstagram({ workspaceId: data.workspaceId, id: data.id }),
    getTranslations("metaConversions"),
  ])
  // Instagram Business Login accounts have no Conversions API.
  const unsupported = integrationInstagram.type !== "facebook"

  // The connection comes from what the integration stores — never from asking
  // Meta — and only plain fields reach the client: the encrypted token stays here.
  return (
    <CapiSettingsSummary
      channel="instagram"
      connection={resolveIntegrationCapiConnection(
        "instagram",
        integrationInstagram,
      )}
      integration={{
        id: integrationInstagram.id,
        inboxId: integrationInstagram.inboxId,
      }}
      unsupported={unsupported}
      workspaceId={data.workspaceId}
    >
      {unsupported ? (
        <div className="flex flex-col items-start gap-3 rounded-md border bg-muted/30 p-4">
          <p className="text-muted-foreground text-sm">
            {t("unsupportedExplanation")}
          </p>
          <Link
            className={buttonVariants()}
            href={`/channels/create?channel=instagram-facebook&workspaceId=${data.workspaceId}`}
          >
            {t("connectViaFacebook")}
          </Link>
        </div>
      ) : null}
    </CapiSettingsSummary>
  )
}
