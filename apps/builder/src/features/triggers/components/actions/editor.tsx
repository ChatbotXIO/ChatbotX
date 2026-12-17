import {
  type TriggerAction,
  triggerActions,
} from "@chatbotx.io/database/partials"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { useTranslations } from "next-intl"
import { SetCustomField } from "@/features/contacts/components/add-custom-field-dialog"
import { BotPauseDurationFormField } from "@/features/conversations/components/bot-pause-duration-form-field"
import { CustomFieldSelect } from "@/features/custom-fields/custom-field-select"
import { useFlowSelectOptions } from "@/features/flows/provider/flow-hook"
import { FlowNodePickerFields } from "@/features/flows/react-flow/steps/start-external-node/flow-node-picker-fields"
import { GoogleAdsConversionFields } from "@/features/integration-google-ads/components/google-ads-conversion-fields"
import { MetaCapiEventFields } from "@/features/meta-conversions/components/meta-capi-event-fields"
import { TagMultiSelectField } from "@/features/tags/components/tag-picker-field"
import { PipelineActionEditor } from "./pipeline-action-editor"
import { GoogleSheetAction } from "./run-google-sheet"
import { SequenceActionEditor } from "./sequence-action-editor"

export const ActionEditor = ({
  parentName,
  type,
}: {
  parentName: string
  type: TriggerAction
}) => {
  const t = useTranslations()
  const flowOptions = useFlowSelectOptions()

  switch (type) {
    case triggerActions.enum.addTag:
    case triggerActions.enum.removeTag: {
      return <TagMultiSelectField name={`${parentName}.tagIds`} />
    }
    case triggerActions.enum.addSequence:
    case triggerActions.enum.removeSequence:
      return <SequenceActionEditor parentName={parentName} />
    case triggerActions.enum.setCustomField:
      return (
        <div className="flex flex-col gap-4">
          <SetCustomField includeBotFields parentName={parentName} />
        </div>
      )
    case triggerActions.enum.clearCustomField:
      return (
        <CustomFieldSelect
          includeBotFields
          label=""
          name={`${parentName}.customFieldId`}
        />
      )
    case triggerActions.enum.startAnotherFlow:
      return (
        <ComboboxField
          emptyText={t("actions.noRecordFound")}
          name={`${parentName}.flowId`}
          options={flowOptions}
          placeholder={t("actions.pleaseSelect")}
          required={true}
        />
      )
    case triggerActions.enum.startExternalStep:
      return <FlowNodePickerFields parentName={parentName} />
    case triggerActions.enum.pipeline:
      return <PipelineActionEditor parentName={parentName} />
    case triggerActions.enum.transferConversationToHuman:
      return (
        <div className="flex flex-col gap-4">
          <SwitchField
            label={t("trigger.actions.notifyAdmins")}
            name={`${parentName}.notifyAdmins`}
            required
          />
          <BotPauseDurationFormField name={`${parentName}.botPauseDuration`} />
        </div>
      )
    case triggerActions.enum.runGoogleSheet:
      return <GoogleSheetAction parentName={parentName} />
    case triggerActions.enum.sendMetaCapiEvent:
      return <MetaCapiEventFields parentName={parentName} />
    case triggerActions.enum.sendGoogleAdsConversion:
      return <GoogleAdsConversionFields parentName={parentName} />
    default:
      return null
  }
}
