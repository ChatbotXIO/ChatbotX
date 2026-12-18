"use client"

import {
  type CustomFieldType,
  channelTypes,
} from "@chatbotx.io/database/partials"
import {
  type GetUserDataStepSchema,
  getUserDataStepSchema,
  ReplyFormat,
} from "@chatbotx.io/flow-config"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { InputNumberField } from "@chatbotx.io/ui/components/form/input-number-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { zodResolver } from "@hookform/resolvers/zod"
import { KeyboardIcon, Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useMemo, useState } from "react"
import { useForm, useFormContext, useWatch } from "react-hook-form"
import { TiptapEditorField } from "@/components/tiptap/tiptap-editor-field"
import CustomFieldField from "@/features/custom-fields/components/custom-field-field"
import { BaseStepEditor } from "../base/editor"
import DelayUnitSelect from "../wait/components/delay-unit-select"

type GetUserDataStepFormProps = {
  parentName: string
  /** The node's channel; this form is nested and has no `beforeStep` of its own. */
  channel?: string | null
  onSuccess?: () => void
  onCancel?: () => void
}

function resolveOutputFieldTypes(
  replyFormat: string,
): CustomFieldType[] | undefined {
  if (replyFormat === ReplyFormat.anyInput) {
    return ["shortText"]
  }

  return
}

function supportsContactHint(replyFormat: string): boolean {
  return replyFormat === ReplyFormat.phone || replyFormat === ReplyFormat.email
}

const GetUserDataStepForm = ({
  parentName,
  channel,
  onSuccess,
  onCancel,
}: GetUserDataStepFormProps) => {
  const t = useTranslations()

  const { getValues: getParentValues, setValue: setParentValue } =
    useFormContext()

  const form = useForm({
    resolver: zodResolver(getUserDataStepSchema),
    defaultValues: {
      ...getParentValues(parentName),
    },
    mode: "onChange",
  })

  useEffect(() => {
    form.reset(getParentValues(parentName))
  }, [form, getParentValues, parentName])

  const replyFormatOptions = useMemo(
    () =>
      Object.entries(ReplyFormat).map(([key, value]) => ({
        label: t(`fields.replyFormat.${key}`),
        value,
      })),
    [t],
  )

  const beforeStepChannel = getParentValues("beforeStep")?.channel
  const isVoice = beforeStepChannel === channelTypes.enum.voice
  const hidesSkip = isVoice || beforeStepChannel === channelTypes.enum.sms
  const autoSkip = useWatch({ name: "autoSkip", control: form.control })
  const replyFormat = useWatch({ name: "replyFormat", control: form.control })
  const outputFieldTypes = resolveOutputFieldTypes(replyFormat)
  const showHintAvailable = supportsContactHint(replyFormat)

  const handleCancel = () => {
    form.reset()
    onCancel?.()
  }

  const onSubmit = (data: GetUserDataStepSchema) => {
    setParentValue(`${parentName}.message`, data.message)
    setParentValue(`${parentName}.replyFormat`, data.replyFormat)
    setParentValue(`${parentName}.outputFieldId`, data.outputFieldId)
    setParentValue(`${parentName}.retryMessage`, data.retryMessage)
    setParentValue(`${parentName}.skipButtonLabel`, data.skipButtonLabel)
    setParentValue(
      `${parentName}.showHint`,
      supportsContactHint(data.replyFormat) && Boolean(data.showHint),
    )
    setParentValue(`${parentName}.autoSkip`, data.autoSkip)
    setParentValue(`${parentName}.autoSkipTimeValue`, data.autoSkipTimeValue)
    setParentValue(`${parentName}.autoSkipTimeUnit`, data.autoSkipTimeUnit)
    setParentValue(
      `${parentName}.autoSkipFailAttempts`,
      data.autoSkipFailAttempts,
    )
    onSuccess?.()
  }

  return (
    <Form {...form}>
      <form
        className="flex max-h-[calc(100vh-120px)] flex-col gap-6 overflow-y-scroll px-1"
        onSubmit={form.handleSubmit(onSubmit)}
      >
        <SelectField
          description={
            replyFormat === ReplyFormat.location
              ? t("fields.replyFormat.locationDescription")
              : undefined
          }
          label={t("fields.replyFormat.label")}
          name="replyFormat"
          options={replyFormatOptions}
          required
        />

        <CustomFieldField
          customFieldTypes={outputFieldTypes}
          emptyText={t("actions.noRecordFound")}
          includeBotFields
          label={t("fields.outputCustomField.label")}
          name="outputFieldId"
          placeholder={t("actions.pleaseSelect")}
          required
        />

        <TiptapEditorField
          channel={channel}
          includeBotFieldVariables
          label={t("fields.retryMessage.label")}
          name="retryMessage"
          textFormatting
        />

        {isVoice ? (
          <p className="text-muted-foreground text-sm">
            {t("flows.getUserData.voiceHint")}
          </p>
        ) : (
          !hidesSkip && (
            <InputField
              label={t("fields.skipButtonLabel.label")}
              name="skipButtonLabel"
            />
          )
        )}

        {showHintAvailable && (
          <SwitchField
            description={t("fields.showHint.description")}
            label={t("fields.showHint.label")}
            name="showHint"
          />
        )}

        <SwitchField label={t("fields.autoSkip.label")} name="autoSkip" />

        {typeof autoSkip === "boolean" && autoSkip && (
          <>
            <div className="flex flex-col justify-between gap-2">
              <Label>{t("fields.autoSkipTime.label")}</Label>
              <div className="flex justify-between gap-2">
                <InputNumberField
                  max={100}
                  min={1}
                  name="autoSkipTimeValue"
                  required
                  stepper={1}
                />
                <DelayUnitSelect name="autoSkipTimeUnit" required />
              </div>
            </div>

            <InputNumberField
              label={t("fields.autoSkipFailAttempts.label")}
              max={100}
              min={1}
              name="autoSkipFailAttempts"
              required
              stepper={1}
            />
          </>
        )}

        <div className="flex justify-end gap-2">
          <Button
            onClick={handleCancel}
            size="sm"
            type="button"
            variant="ghost"
          >
            {t("actions.cancel")}
          </Button>
          <Button disabled={!form.formState.isValid} size="sm" type="submit">
            {form.formState.isSubmitting && (
              <Loader2Icon className="animate-spin" />
            )}
            {t("actions.confirm")}
          </Button>
        </div>
      </form>
    </Form>
  )
}

const GetUserDataStepEditor = ({ parentName }: { parentName: string }) => {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  // Read here, in the node form: the dialog's own form has no `beforeStep`.
  const channel = useWatch({ name: "beforeStep.channel" })

  return (
    <BaseStepEditor icon={KeyboardIcon} title={t("flows.actions.getUserData")}>
      <div className="flex flex-col gap-3">
        <TiptapEditorField
          channel={channel}
          includeBotFieldVariables
          label={t("fields.messages.label")}
          name={`${parentName}.message`}
          required
          textFormatting
        />

        <Dialog onOpenChange={setOpen} open={open}>
          <DialogTrigger
            render={
              <div className="flex justify-center">
                <Button size="sm" variant="outline">
                  {t("actions.edit")}
                </Button>
              </div>
            }
          />
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t("flows.actions.getUserData")}</DialogTitle>
              <DialogDescription />
            </DialogHeader>

            <GetUserDataStepForm
              channel={channel}
              onCancel={() => setOpen(false)}
              onSuccess={() => setOpen(false)}
              parentName={parentName}
            />
          </DialogContent>
        </Dialog>
      </div>
    </BaseStepEditor>
  )
}

export default GetUserDataStepEditor
