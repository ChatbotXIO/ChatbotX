import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { useTranslations } from "next-intl"
import { useMemo } from "react"

/** "Any network" in the picker; stored as null. */
const ANY = ""

/**
 * What a lead condition listens to: a network, a lead form and an ad account, each optional
 * (empty = any). They live in `value`, as the evaluator reads them.
 */
export const LeadReceivedCondition = ({
  parentName,
}: {
  parentName: string
}) => {
  const t = useTranslations("trigger.conditions.leadReceivedFilters")
  const networkOptions = useMemo(
    () => [
      { value: ANY, label: t("anyNetwork") },
      { value: "meta", label: t("meta") },
      { value: "none", label: t("conversation") },
    ],
    [t],
  )
  return (
    <div className="flex flex-col gap-3">
      <SelectField
        label={t("network")}
        name={`${parentName}.value.network`}
        options={networkOptions}
      />
      <InputField
        description={t("formHint")}
        label={t("form")}
        name={`${parentName}.value.formId`}
        placeholder={t("anyForm")}
      />
      <InputField
        description={t("adAccountHint")}
        label={t("adAccount")}
        name={`${parentName}.value.adAccountId`}
        placeholder={t("anyAdAccount")}
      />
    </div>
  )
}
