"use client"

import {
  ZALO_FRIEND_REQUEST_MESSAGE_MAX,
  type ZaloPersonalFriendRequestStepSchema,
  zaloPersonalFriendTargets,
} from "@chatbotx.io/flow-config"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { TextareaField } from "@chatbotx.io/ui/components/form/textarea-field"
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
import { UserPlusIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import { useForm, useFormContext, useWatch } from "react-hook-form"
import { z } from "zod"
import { BaseStepEditor } from "../base/editor"

/** "Another customer" is a switch in the dialog, as in the product's card. */
const formSchema = z
  .object({
    otherUser: z.boolean(),
    zaloUserId: z.string().trim().max(200),
    message: z.string().trim().min(1).max(ZALO_FRIEND_REQUEST_MESSAGE_MAX),
  })
  .refine((data) => !data.otherUser || data.zaloUserId.length > 0, {
    path: ["zaloUserId"],
  })
type FormValues = z.infer<typeof formSchema>

const toForm = (step: ZaloPersonalFriendRequestStepSchema): FormValues => ({
  otherUser: step.target === zaloPersonalFriendTargets.enum.otherUser,
  zaloUserId: step.zaloUserId,
  message: step.message,
})

export default function ZaloPersonalFriendRequestEditor({
  parentName,
}: {
  parentName: string
}) {
  const t = useTranslations()
  return (
    <BaseStepEditor
      icon={UserPlusIcon}
      title={t("flows.actions.zaloPersonalFriendRequest")}
    >
      <FriendRequestDialog parentName={parentName} />
    </BaseStepEditor>
  )
}

function FriendRequestDialog({ parentName }: { parentName: string }) {
  const t = useTranslations()
  const [open, setOpen] = useState(false)
  const { getValues, setValue } = useFormContext()
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: toForm(getValues(parentName)),
    mode: "onChange",
  })
  const otherUser = useWatch({ control: form.control, name: "otherUser" })

  const onSubmit = (values: FormValues) => {
    setValue(
      `${parentName}.target`,
      values.otherUser
        ? zaloPersonalFriendTargets.enum.otherUser
        : zaloPersonalFriendTargets.enum.currentContact,
      { shouldDirty: true },
    )
    setValue(
      `${parentName}.zaloUserId`,
      values.otherUser ? values.zaloUserId : "",
      {
        shouldDirty: true,
      },
    )
    setValue(`${parentName}.message`, values.message, { shouldDirty: true })
    setOpen(false)
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        if (next) {
          form.reset(toForm(getValues(parentName)))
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
          <DialogTitle>
            {t("flows.actions.zaloPersonalFriendRequest")}
          </DialogTitle>
          <DialogDescription>
            {t("zaloPersonal.steps.friendRequestDescription")}
          </DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form
            className="flex w-full flex-col gap-4"
            onSubmit={form.handleSubmit(onSubmit)}
          >
            <SwitchField
              label={t("zaloPersonal.steps.otherUser")}
              name="otherUser"
            />
            {otherUser && (
              <InputField
                description={t("zaloPersonal.steps.zaloUserIdHint")}
                label={t("zaloPersonal.steps.zaloUserId")}
                name="zaloUserId"
                required
              />
            )}
            <TextareaField
              label={t("zaloPersonal.steps.friendMessage")}
              maxLength={ZALO_FRIEND_REQUEST_MESSAGE_MAX}
              name="message"
              required
            />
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
