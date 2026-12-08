"use client"

import {
  ZALO_FIND_USER_MESSAGE_MAX,
  ZALO_FRIEND_REQUEST_MESSAGE_MAX,
  type ZaloPersonalFindUserStepSchema,
} from "@chatbotx.io/flow-config"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { SearchIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useMemo, useState } from "react"
import { useForm, useFormContext, useWatch } from "react-hook-form"
import { z } from "zod"
import { TiptapEditorField } from "@/components/tiptap/tiptap-editor-field"
import { CustomFieldSelect } from "@/features/custom-fields/custom-field-select"
import { useInboxList } from "@/features/inboxes/provider/inbox-hook"
import { BaseStepEditor } from "../base/editor"

/**
 * The dialog's own form: pickers use "" for "none", the step stores `null`.
 * Converted on save, so the stored step always matches its schema.
 */
const formSchema = z
  .object({
    inboxId: z.string().optional(),
    phoneNumber: z.string().trim().min(1).max(200),
    addFriend: z.boolean(),
    friendRequestMessage: z
      .string()
      .trim()
      .max(ZALO_FRIEND_REQUEST_MESSAGE_MAX),
    createContact: z.boolean(),
    sendMessage: z.boolean(),
    message: z.string().trim().max(ZALO_FIND_USER_MESSAGE_MAX),
    zaloUserIdFieldId: z.string().optional(),
    zaloNameFieldId: z.string().optional(),
    zaloAvatarFieldId: z.string().optional(),
  })
  .refine((data) => !data.addFriend || data.friendRequestMessage.length > 0, {
    path: ["friendRequestMessage"],
  })
  .refine((data) => !data.sendMessage || data.message.length > 0, {
    path: ["message"],
  })
type FormValues = z.infer<typeof formSchema>

const orNull = (value: string | undefined): string | null => value || null

export const toZaloPersonalFindUserForm = (
  step: ZaloPersonalFindUserStepSchema,
): FormValues => ({
  inboxId: step.inboxId ?? undefined,
  phoneNumber: step.phoneNumber,
  addFriend: step.addFriend,
  friendRequestMessage: step.friendRequestMessage,
  createContact: step.createContact,
  // Steps saved before these fields existed have neither.
  sendMessage: step.sendMessage ?? false,
  message: step.message ?? "",
  zaloUserIdFieldId: step.zaloUserIdFieldId ?? "",
  zaloNameFieldId: step.zaloNameFieldId ?? "",
  zaloAvatarFieldId: step.zaloAvatarFieldId ?? "",
})

export const fromZaloPersonalFindUserForm = (
  values: FormValues,
): Omit<
  ZaloPersonalFindUserStepSchema,
  "id" | "stepType" | "states" | "nodeId"
> => ({
  inboxId: orNull(values.inboxId),
  phoneNumber: values.phoneNumber,
  addFriend: values.addFriend,
  friendRequestMessage: values.addFriend ? values.friendRequestMessage : "",
  createContact: values.createContact,
  sendMessage: values.sendMessage,
  message: values.sendMessage ? values.message : "",
  zaloUserIdFieldId: orNull(values.zaloUserIdFieldId),
  zaloNameFieldId: orNull(values.zaloNameFieldId),
  zaloAvatarFieldId: orNull(values.zaloAvatarFieldId),
})

export default function ZaloPersonalFindUserEditor({
  parentName,
}: {
  parentName: string
}) {
  const t = useTranslations()
  return (
    <BaseStepEditor
      icon={SearchIcon}
      title={t("flows.actions.zaloPersonalFindUser")}
    >
      <FindUserDialog parentName={parentName} />
    </BaseStepEditor>
  )
}

function FindUserDialog({ parentName }: { parentName: string }) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const { getValues, setValue } = useFormContext()
  const inboxes = useInboxList({ enabled: open })
  const accountOptions = useMemo(
    () =>
      inboxes
        .filter((inbox) => inbox.channel === "zaloPersonal")
        .map((inbox) => ({ label: inbox.name, value: inbox.id })),
    [inboxes],
  )

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: toZaloPersonalFindUserForm(getValues(parentName)),
    mode: "onChange",
  })
  const addFriend = useWatch({ control: form.control, name: "addFriend" })
  const sendMessage = useWatch({ control: form.control, name: "sendMessage" })

  const onSubmit = (values: FormValues) => {
    for (const [key, value] of Object.entries(
      fromZaloPersonalFindUserForm(values),
    )) {
      setValue(`${parentName}.${key}`, value, { shouldDirty: true })
    }
    setOpen(false)
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        if (next) {
          form.reset(toZaloPersonalFindUserForm(getValues(parentName)))
        }
        setOpen(next)
      }}
      open={open}
    >
      <DialogTrigger
        render={
          <div className="flex justify-center">
            <Button size="sm" type="button" variant="outline">
              {t("actions.edit")}
            </Button>
          </div>
        }
      />
      <DialogContent className="max-h-screen max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("flows.actions.zaloPersonalFindUser")}</DialogTitle>
          <DialogDescription>
            {t("zaloPersonal.steps.findUserDescription")}
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            className="flex w-full flex-col gap-4"
            onSubmit={form.handleSubmit(onSubmit)}
          >
            <SelectField
              allowClear
              clearLabel={t("zaloPersonal.steps.accountCurrent")}
              label={t("zaloPersonal.steps.account")}
              name="inboxId"
              options={accountOptions}
              placeholder={t("zaloPersonal.steps.accountCurrent")}
            />
            {/* A phone number: variables, but no emoji. */}
            <TiptapEditorField
              description={t("zaloPersonal.steps.phoneNumberHint")}
              includeBotFieldVariables
              label={t("fields.phoneNumber.label")}
              name="phoneNumber"
              required
              showEmojiPicker={false}
            />
            <div className="flex flex-col gap-2 rounded-md border border-dashed p-3">
              <span className="font-medium text-sm">
                {t("zaloPersonal.steps.ifFound")}
              </span>
              <SwitchField
                label={t("zaloPersonal.steps.addFriend")}
                name="addFriend"
              />
              {addFriend && (
                <TiptapEditorField
                  includeBotFieldVariables
                  label={t("zaloPersonal.steps.friendMessage")}
                  maxLength={ZALO_FRIEND_REQUEST_MESSAGE_MAX}
                  name="friendRequestMessage"
                  required
                />
              )}
              <SwitchField
                label={t("zaloPersonal.steps.createContact")}
                name="createContact"
              />
              <SwitchField
                label={t("zaloPersonal.steps.sendMessage")}
                name="sendMessage"
              />
              {sendMessage && (
                <TiptapEditorField
                  description={t("zaloPersonal.steps.sendMessageHint")}
                  includeBotFieldVariables
                  label={t("zaloPersonal.steps.message")}
                  maxLength={ZALO_FIND_USER_MESSAGE_MAX}
                  name="message"
                  required
                />
              )}
            </div>
            <CustomFieldSelect
              allowCreate
              clearable
              label={t("zaloPersonal.steps.saveUserId")}
              name="zaloUserIdFieldId"
            />
            <CustomFieldSelect
              allowCreate
              clearable
              label={t("zaloPersonal.steps.saveName")}
              name="zaloNameFieldId"
            />
            <CustomFieldSelect
              allowCreate
              clearable
              label={t("zaloPersonal.steps.saveAvatar")}
              name="zaloAvatarFieldId"
            />
            <p className="text-muted-foreground text-xs">
              {t("zaloPersonal.steps.findUserBranches")}
            </p>
            <DialogFooter>
              <DialogClose
                render={
                  <Button size="sm" variant="ghost">
                    {t("actions.cancel")}
                  </Button>
                }
              />
              <Button
                disabled={
                  !form.formState.isValid || form.formState.isSubmitting
                }
                size="sm"
                type="submit"
              >
                {t("actions.save")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}
