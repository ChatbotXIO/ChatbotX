"use client"

import { channelTypes } from "@chatbotx.io/database/partials"
import type { IntegrationMessengerModel } from "@chatbotx.io/database/types"
import { fileTypes } from "@chatbotx.io/sdk"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@chatbotx.io/ui/components/ui/accordion"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { DialogFooter } from "@chatbotx.io/ui/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { createId, isNumericId } from "@chatbotx.io/utils"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import {
  EllipsisVerticalIcon,
  Loader2Icon,
  PlusIcon,
  Trash2Icon,
  TrashIcon,
  UserIcon,
} from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useEffect } from "react"
import { useFieldArray } from "react-hook-form"
import { toast } from "sonner"
import { MediaLibraryOrInsertLink } from "@/components/media-library-or-insert-link"
import { useFlowSelectOptions } from "@/features/flows/provider/flow-hook"
import { MarkReadOnOutboundField } from "@/features/inboxes/components/mark-read-on-outbound-field"
import { useInvalidateInboxes } from "@/features/inboxes/provider/inbox-hook"
import PersistentMenuField from "../integration-webchat/components/persistent-menu-field"
import { updateMessengerAction } from "./actions/update-messenger-action"
import { TagSyncCard } from "./components/tag-sync-card"
import { updateMessengerRequest } from "./schema/action"

type UpdateMessengerFormProps = {
  workspaceId: string
  integrationMessenger: Pick<
    IntegrationMessengerModel,
    | "id"
    | "workspaceId"
    | "pageId"
    | "syncTagEnabledAt"
    | "welcomeFlowId"
    | "persistentMenus"
    | "conversationStarters"
    | "personas"
  >
  markReadOnOutbound: boolean
}

export function UpdateMessengerForm({
  workspaceId,
  integrationMessenger,
  markReadOnOutbound,
}: UpdateMessengerFormProps) {
  const t = useTranslations()
  const router = useRouter()
  const invalidateInboxes = useInvalidateInboxes()

  const flowOptions = useFlowSelectOptions()

  const { form, handleSubmitWithAction } = useHookFormAction(
    updateMessengerAction.bind(
      null,
      integrationMessenger.workspaceId,
      integrationMessenger.id,
    ),
    zodResolver(updateMessengerRequest),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.updatedSuccess", {
              feature: t("fields.messenger.label"),
            }),
          )
          invalidateInboxes()
          router.push(`/space/${workspaceId}/settings/channels/messenger`)
        },
        onError: ({ error }) => {
          toast.error(error.serverError || "Failed to update messenger.")
        },
      },
      formProps: {
        mode: "onChange",
        defaultValues: {
          welcomeFlowId: null,
          persistentMenus: [],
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

  const {
    fields: personas,
    append: appendPersona,
    remove: removePersona,
    update: updatePersona,
  } = useFieldArray({
    control: form.control,
    name: "personas",
  })
  const setPersonaDefault = (index: number) => {
    // Read raw form values, NOT the useFieldArray `fields` (`personas`): each
    // `fields` item carries react-hook-form's auto-generated key (keyName
    // default "id"), which shadows our real persona id. Spreading a `fields`
    // item back would persist that generated UUID over the stable createId().
    const current = form.getValues("personas") ?? []
    current.forEach((persona, i) => {
      updatePersona(i, {
        ...persona,
        isDefault: i === index ? !persona.isDefault : false,
      })
    })
  }

  useEffect(() => {
    if (integrationMessenger) {
      const {
        persistentMenus: persistentMenusArray,
        conversationStarters: conversationStartersArray,
        personas: personasArray,
        welcomeFlowId,
      } = integrationMessenger

      form.reset({
        welcomeFlowId: welcomeFlowId?.toString() ?? null,
        persistentMenus: persistentMenusArray,
        conversationStarters: conversationStartersArray,
        markReadOnOutbound,
        // Normalize persona ids to numeric Snowflakes. Legacy rows may carry no
        // id (backfill) or a UUID from an older ID scheme (migrate to Snowflake).
        personas: personasArray.map((persona) => ({
          ...persona,
          id: persona.id && isNumericId(persona.id) ? persona.id : createId(),
        })),
      })
    }
  }, [integrationMessenger, markReadOnOutbound, form])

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

        <Card>
          <CardHeader>
            <CardTitle>
              <Label>{t("messenger.personas")}</Label>
            </CardTitle>
            <CardDescription>
              {t("messenger.personasDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-2">
              <Accordion className="w-full">
                {personas.map((persona, index) => (
                  <AccordionItem
                    className="flex flex-col gap-2"
                    key={persona.id}
                    value={`personas-${persona.id}`}
                  >
                    <div className="flex items-center justify-between">
                      <AccordionTrigger>
                        {t("fields.persona.label", { plural: 0 })} #{index + 1}
                      </AccordionTrigger>
                      <div className="flex flex-end gap-2">
                        {persona.isDefault && (
                          <Badge
                            className="cursor-pointer"
                            onClick={() => setPersonaDefault(index)}
                          >
                            {t("messenger.defaultPersona")}
                          </Badge>
                        )}
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <Button
                                aria-label="Open menu"
                                className="flex size-8 p-0 data-[state=open]:bg-muted"
                                variant="ghost"
                              >
                                <EllipsisVerticalIcon
                                  aria-hidden="true"
                                  className="size-4"
                                />
                              </Button>
                            }
                          />
                          <DropdownMenuContent align="end" className="w-40">
                            <DropdownMenuItem
                              onClick={() => setPersonaDefault(index)}
                            >
                              <UserIcon className="me-2" />
                              {persona.isDefault
                                ? t("actions.unsetDefaultAgent")
                                : t("fields.isDefault.label")}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="text-destructive"
                              onClick={() => removePersona(index)}
                            >
                              <Trash2Icon className="me-2" />
                              {t("actions.delete")}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                    <AccordionContent className="flex flex-col gap-4">
                      <InputField
                        label={t("fields.name.label")}
                        name={`personas.${index}.name`}
                        placeholder={t("fields.name.placeholder")}
                        required
                      />

                      <Label>{t("fields.imageProfileUrl.label")}</Label>
                      <Card>
                        <CardContent>
                          <MediaLibraryOrInsertLink
                            fileType={fileTypes.enum.image}
                            parentName={`personas.${index}.profilePicture`}
                            uploadPath={`public/space/${workspaceId}/personas/${persona.id}/profile-picture`}
                          />
                        </CardContent>
                      </Card>
                    </AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>

              <Button
                onClick={() =>
                  appendPersona({
                    id: createId(),
                    name: "",
                    profilePicture: {
                      id: createId(),
                      mode: fileTypes.enum.file,
                      url: "",
                    },
                    isDefault: !personas.length,
                  })
                }
                size="sm"
                type="button"
                variant="outline"
              >
                <PlusIcon className="h-4 w-4" />
                {t("actions.addFeature", {
                  feature: t("fields.persona.label", { plural: 0 }),
                })}
              </Button>
            </div>
          </CardContent>
        </Card>

        <TagSyncCard
          integrationId={integrationMessenger.id}
          pageId={integrationMessenger.pageId}
          syncTagEnabledAt={integrationMessenger.syncTagEnabledAt}
          workspaceId={workspaceId}
        />

        <MarkReadOnOutboundField />

        <PersistentMenuField channel={channelTypes.enum.messenger} />

        <DialogFooter>
          <Button
            onClick={() =>
              router.push(`/space/${workspaceId}/settings/channels/messenger`)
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
