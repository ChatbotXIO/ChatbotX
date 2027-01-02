"use client"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { SettingRow } from "@/components/setting-row"
import { useIntelligenceSettings } from "../hooks/use-intelligence"

export function IntelligenceSettingsCard({
  workspaceId,
}: {
  workspaceId: string
}) {
  const t = useTranslations("conversationIntelligence")
  const query = useIntelligenceSettings(workspaceId)
  if (query.isPending) {
    return <Skeleton className="h-20 w-full" />
  }
  return (
    <Card>
      <CardContent>
        <SettingRow
          // Shows the feature description here, not its on/off state.
          description={query.isError ? t("error") : t("activationHint")}
          label={t("title")}
        >
          {query.isError ? (
            <Button onClick={() => query.refetch()} variant="outline">
              {t("reload")}
            </Button>
          ) : (
            <Link
              className={buttonVariants({ variant: "outline" })}
              href={`/space/${workspaceId}/settings/conversation-intelligence`}
            >
              {t("manage")}
            </Link>
          )}
        </SettingRow>
      </CardContent>
    </Card>
  )
}
