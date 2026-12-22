"use client"

import { channelTypes } from "@chatbotx.io/database/partials"
import type { IntegrationInstagramModel } from "@chatbotx.io/database/types"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@chatbotx.io/ui/components/ui/accordion"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { DialogFooter } from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon, PlusIcon, TrashIcon } from "lucide-react"
import { useParams, useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect } from "react"
import { useFieldArray } from "react-hook-form"
import { toast } from "sonner"
import { useFlowSelectOptions } from "@/features/flows/provider/flow-hook"
import { MarkReadOnOutboundField } from "@/features/inboxes/components/mark-read-on-outbound-field"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import PersistentMenuField from "@/features/integration-webchat/components/persistent-menu-field"
import { updateInstagramAction } from "../actions/update-instagram-action"
import {
  type ConversationStarter,
  type PersistentMenuSchema,
  updateInstagramRequest,
} from "../schema/action"

type UpdateInstagramFormProps = {
  integrationInstagram: Pick<
    IntegrationInstagramModel,
    "id" | "welcomeFlowId" | "persistentMenus" | "conversationStarters"
  >
  markReadOnOutbound: boolean
}

export function UpdateInstagramForm({
  integrationInstagram,
  markReadOnOutbound,
}: UpdateInstagramFormProps) {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const t = useTranslations()
  const router = useRouter()
  const invalidateInboxes = useInvalidateInboxes()
  const flowOptions = useFlowSelectOptions()

  const { form, handleSubmitWithAction } = useHookFormAction(
    updateInstagramAction.bind(null, workspaceId, integrationInstagram.id),
    zodResolver(updateInstagramRequest),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.updatedSuccess", {
              feature: t("fields.instagram.label"),
            }),
          )
          invalidateInboxes()
          router.push(`/space/${workspaceId}/settings/channels/instagram`)
        },
        onError: ({ error }) => {
          toast.error(error.serverError || "Failed to update Instagram.")
        },
      },
      formProps: {
        mode: "onChange",
        defaultValues: {
          welcomeFlowId: null,
          conversationStarters: [],
          markReadOnOutbound,
        },
      },
    },
  )

  const {
    fields: conversationStarters,
    append: appendConversationStarters,
    remove: removeConversationStarters,
  } = useFieldArray({
    control: form.control,
    name: "conversationStarters",
  })

  useEffect(() => {
    if (integrationInstagram) {
      form.reset({
        welcomeFlowId: integrationInstagram.welcomeFlowId ?? null,
        persistentMenus:
          (integrationInstagram.persistentMenus as PersistentMenuSchema[]) ??
          [],
        conversationStarters:
          (integrationInstagram.conversationStarters as ConversationStarter[]) ??
          [],
        markReadOnOutbound,
      })
    }
  }, [integrationInstagram, markReadOnOutbound, form])

  return (
    <Form {...form}>
      <form className="space-y-6" onSubmit={handleSubmitWithAction}>
        <ComboboxField
          allowClear
          clearLabel={t("messages.none")}
          description={t("fields.welcomeFlowId.description")}
          emptyText={t("actions.noRecordFound")}
          emptyValue={null}
          label={t("fields.welcomeFlowId.label")}
          name="welcomeFlowId"
          options={flowOptions}
          placeholder={t("actions.pleaseSelect")}
        />

        <Card>
          <CardHeader>
            <CardTitle>
              <Label>{t("messenger.conversationStarters")}</Label>
            </CardTitle>
            <CardDescription>
              {t("messenger.conversationStartersDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              <Accordion className="w-full">
                {conversationStarters.map((_, index) => (
                  <AccordionItem
                    className="flex flex-col gap-2"
                    // biome-ignore lint/suspicious/noArrayIndexKey: wip
                    key={index}
                    value={`conversationStarter-${index}`}
                  >
                    <div className="flex items-center justify-between">
                      <AccordionTrigger>
                        {t("fields.conversationStarter.label", { plural: 0 })} #
                        {index + 1}
                      </AccordionTrigger>
                      <Button
                        onClick={() => removeConversationStarters(index)}
                        size="icon"
                        type="button"
                        variant="ghost"
                      >
                        <TrashIcon className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                    <AccordionContent className="flex flex-col gap-4">
                      <InputField
                        label={t("fields.question.label")}
                        name={`conversationStarters.${index}.question`}
                        placeholder={t("fields.question.placeholder")}
                        required
                      />

                      <SelectField
                        label={t("fields.flowId.label")}
                        name={`conversationStarters.${index}.flowId`}
                        options={flowOptions}
                        required
                      />
                    </AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>

              <Button
                onClick={() =>
                  appendConversationStarters({
                    question: "",
                    flowId: "",
                  })
                }
                size="sm"
                type="button"
                variant="outline"
              >
                <PlusIcon className="h-4 w-4" />
                {t("actions.addFeature", {
                  feature: t("fields.conversationStarter.label", { plural: 0 }),
                })}
              </Button>
            </div>
          </CardContent>
        </Card>

        <PersistentMenuField channel={channelTypes.enum.instagram} />

        <MarkReadOnOutboundField />

        <DialogFooter>
          <Button
            onClick={() =>
              router.push(`/space/${workspaceId}/settings/channels/instagram`)
            }
            type="button"
            variant="link"
          >
            {t("actions.cancel")}
          </Button>
          <Button
            disabled={!form.formState.isValid || form.formState.isSubmitting}
            type="submit"
          >
            {form.formState.isSubmitting && (
              <Loader2Icon className="animate-spin" />
            )}
            {t("actions.update")}
          </Button>
        </DialogFooter>
      </form>
    </Form>
  )
}
