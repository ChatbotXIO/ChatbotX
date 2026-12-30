"use client"

import {
  type LeadConnectorStepSchema,
  stateTypes,
} from "@chatbotx.io/flow-config"
import { ContactIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useWatch } from "react-hook-form"
import { useLeadConnectorStatus } from "@/features/integration-lead-connector/hooks/use-lead-connector-status"
import { BaseStepEditor } from "../base/editor"
import { leadConnectorActionLabelKeys } from "./action-labels"
import { LeadConnectorDialog } from "./dialog"

const LeadConnectorStepEditor = ({ parentName }: { parentName: string }) => {
  const t = useTranslations()
  const { name } = useLeadConnectorStatus()
  const step: LeadConnectorStepSchema = useWatch({ name: parentName })
  const stateLabels = {
    [stateTypes.success]: t("states.success"),
    [stateTypes.error]: t("states.error"),
  }

  return (
    <BaseStepEditor icon={ContactIcon} title={name || t("actions.loading")}>
      <div className="flex flex-col gap-1">
        <p className="text-muted-foreground">
          {t(leadConnectorActionLabelKeys[step.request.action])}
        </p>
        <ul className="flex justify-end gap-3 text-xs">
          {step.states.map((state) => (
            <li
              className={
                state.stateType === stateTypes.success
                  ? "text-green-500"
                  : "text-red-500"
              }
              key={state.id}
            >
              {stateLabels[state.stateType]}
            </li>
          ))}
        </ul>
        <LeadConnectorDialog parentName={parentName} />
      </div>
    </BaseStepEditor>
  )
}

export default LeadConnectorStepEditor
