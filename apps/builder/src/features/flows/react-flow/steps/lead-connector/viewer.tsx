"use client"

import type { LeadConnectorStepSchema } from "@chatbotx.io/flow-config"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { ContactIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useLeadConnectorStatus } from "@/features/integration-lead-connector/hooks/use-lead-connector-status"
import { BaseStateViewer } from "../../states/viewer"
import { BaseStepViewer } from "../base/viewer"
import { leadConnectorActionLabelKeys } from "./action-labels"

const LeadConnectorStepViewer = ({
  data,
}: {
  data: LeadConnectorStepSchema
}) => {
  const t = useTranslations()
  const { name } = useLeadConnectorStatus()

  return (
    <Card className="overflow-hidden p-0">
      <CardContent className="p-0">
        <div className="px-4 py-2">
          <BaseStepViewer
            icon={ContactIcon}
            title={name || t("actions.loading")}
          >
            <p className="text-muted-foreground">
              {t(leadConnectorActionLabelKeys[data.request.action])}
            </p>
          </BaseStepViewer>
        </div>
        {/* React Flow keeps each state's connector on physical Position.Right. */}
        <div className="my-2 mr-3 flex flex-col gap-1">
          {data.states.map((state) => (
            <BaseStateViewer data={state} key={state.id} />
          ))}
        </div>
      </CardContent>
    </Card>
  )
}

export default LeadConnectorStepViewer
