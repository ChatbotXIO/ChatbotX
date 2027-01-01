"use client"

import type { AutomatedResponseType } from "@chatbotx.io/database/partials"
import type { AutomatedResponseModel } from "@chatbotx.io/database/types"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Form, FormMessage } from "@chatbotx.io/ui/components/ui/form"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@chatbotx.io/ui/components/ui/toggle-group"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon, PlusCircleIcon, XIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect, useState } from "react"
import { useFieldArray } from "react-hook-form"
import { toast } from "sonner"
import {
  LockedContent,
  useIsEditorLocked,
} from "@/features/templates/components/locked-editor"
import { useFlowSelectOptions } from "../flows/provider/flow-hook"
import { updateAutomatedResponseAction } from "./actions/update-automated-response-action"
import { KeywordConditionsField } from "./components/keyword-conditions-field"
import { useKeywordFieldNavigation } from "./hooks/use-keyword-field-navigation"
import { responseModes, updateAutomatedResponseRequest } from "./schema/action"

type EditAutomatedResponseFormProps = {
  workspaceId: string
  automatedResponse: AutomatedResponseModel
  type: AutomatedResponseType
}

export default function EditAutomatedResponseForm(
  props: EditAutomatedResponseFormProps,
) {
  const { workspaceId, automatedResponse, type } = props
  const t = useTranslations()
  const isLocked = useIsEditorLocked()
  const router = useRouter()

  const flowOptions = useFlowSelectOptions()
  const [responseMode, setResponseMode] = useState("flowId")

  const {
    form,
    handleSubmitWithAction,
    form: { control, setValue },
  } = useHookFormAction(
    updateAutomatedResponseAction.bind(
      null,
      workspaceId,
      automatedResponse.id,
      type,
    ),
    zodResolver(updateAutomatedResponseRequest),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.updatedSuccess", {
              feature: t("fields.automatedResponse.label"),
            }),
          )
          router.back()
          setTimeout(() => router.refresh())
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
      formProps: {
        mode: "onChange",
        defaultValues: {
          ...(type === "inbound"
            ? { conditions: [] }
            : { keywords: [{ value: "" }] }),
          text: "",
          flowId: "",
        },
      },
      errorMapProps: {},
    },
  )

  useEffect(() => {
    if (automatedResponse) {
      if (automatedResponse.text?.length) {
        setResponseMode("text")
      }
      form.reset({
        folderId: automatedResponse.folderId,
        text: automatedResponse.text,
        flowId: automatedResponse.flowId,
        // Contact rules edit conditions (a rule saved before conditions
        // existed opens as one "contains" condition); Page rules edit exact
        // keywords. Only one is ever submitted.
        ...(type === "inbound"
          ? {
              conditions: automatedResponse.conditions?.length
                ? automatedResponse.conditions
                : [
                    {
                      operator: "contains" as const,
                      values: automatedResponse.keywords,
                    },
                  ],
            }
          : {
              keywords: automatedResponse.keywords.map((m) => ({ value: m })),
            }),
      })
    }
  }, [automatedResponse, form, type])

  const {
    fields: keywords,
    append: appendKeywords,
    remove: removeKeywords,
  } = useFieldArray({
    control,
    name: "keywords",
  })

  const handleKeywordInputKeyDown = useKeywordFieldNavigation(
    form,
    keywords.length,
    () => appendKeywords({ value: "" }),
  )

  return (
    <Form {...form}>
      <form
        className="flex flex-1 flex-col gap-4"
        onSubmit={handleSubmitWithAction}
      >
        <LockedContent className="space-y-4">
          {type === "inbound" ? (
            <KeywordConditionsField />
          ) : (
            <div className="flex flex-col gap-2">
              <Label className="flex-1" htmlFor="keywords">
                {t("fields.keywords.label")}
              </Label>
              <div className="flex flex-col gap-2">
                {keywords.map((_, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: wip
                  <div className="flex gap-2" key={index}>
                    <InputField
                      formItemClassName="w-full sm:w-1/2"
                      name={`keywords.${index}.value`}
                      onKeyDown={(event) => {
                        handleKeywordInputKeyDown(event, index)
                      }}
                    />
                    {index === 0 ? (
                      <div className="w-12">&nbsp;</div>
                    ) : (
                      <Button
                        onClick={() => {
                          removeKeywords(index)
                        }}
                        variant="ghost"
                      >
                        <XIcon />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
              <FormMessage />
              <div>
                <Button
                  onClick={() => {
                    appendKeywords({ value: "" })
                  }}
                  type="button"
                  variant="ghost"
                >
                  <PlusCircleIcon /> {t("actions.addMore")}
                </Button>
              </div>
            </div>
          )}

          <div className="mt-4 flex items-center gap-4">
            <Label className="font-bold" htmlFor="replyMode">
              {t("fields.botResponse.label")}
            </Label>

            <ToggleGroup
              defaultValue={[responseMode]}
              onValueChange={(vals) => {
                const val = vals[0]
                if (val) {
                  setResponseMode(val)
                  if (val === responseModes.enum.flowId) {
                    setValue("text", "")
                  }
                  if (val === responseModes.enum.text) {
                    setValue("flowId", "")
                  }
                }
              }}
              value={[responseMode]}
              variant="outline"
            >
              <ToggleGroupItem
                aria-label="Send flow"
                value={responseModes.enum.flowId}
              >
                {t("fields.flow.label")}
              </ToggleGroupItem>
              <ToggleGroupItem
                aria-label="Send text"
                value={responseModes.enum.text}
              >
                {t("fields.text.label")}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          {responseMode === responseModes.enum.flowId && (
            <ComboboxField
              emptyText={t("actions.noRecordFound")}
              label={t("fields.flowId.label")}
              name="flowId"
              options={flowOptions}
              placeholder={t("actions.pleaseSelect")}
              required
            />
          )}

          {responseMode === responseModes.enum.text && (
            <InputField label={t("fields.text.label")} name="text" required />
          )}
        </LockedContent>

        <div className="flex justify-end gap-4">
          <Button onClick={() => router.back()} type="button" variant="ghost">
            {t("actions.cancel")}
          </Button>
          <Button
            disabled={
              isLocked || !form.formState.isValid || form.formState.isSubmitting
            }
            type="submit"
          >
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
