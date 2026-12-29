"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { HistoryIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import type { AdsCampaignsScope } from "../hooks/use-ads-campaigns-scope"
import { AdsChangeHistorySheet } from "./ads-change-history-sheet"
import { useAdsHistoryViewer } from "./ads-history-viewer"

/** "Change history" of the Campaigns tab: the ad account chosen in the filters, else every account of the workspace. */
export function AdsCampaignsHistoryButton({
  scope,
  workspaceId,
}: {
  scope: AdsCampaignsScope
  workspaceId: string
}) {
  const t = useTranslations()
  const viewer = useAdsHistoryViewer()
  const [isOpen, setOpen] = useState(false)
  const { network, adAccountId } = scope.params
  return (
    <>
      <Button onClick={() => setOpen(true)} type="button" variant="outline">
        <HistoryIcon aria-hidden="true" />
        {t("ads.history.open")}
      </Button>
      {isOpen ? (
        <AdsChangeHistorySheet
          canSeeActors={viewer.canSeeActors}
          me={viewer.me}
          onOpenChange={setOpen}
          scope={{
            title: t("ads.history.title"),
            ...(network ? { network } : {}),
            ...(adAccountId
              ? { adAccountId, networkAccountId: adAccountId }
              : {}),
          }}
          workspaceId={workspaceId}
        />
      ) : null}
    </>
  )
}
