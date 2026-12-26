"use client"

import {
  type StoreSource,
  WEBHOOK_ADS_ATTENTION_CONDITION_TYPE,
  WEBHOOK_MESSAGES_CONDITION_TYPE,
} from "@chatbotx.io/database/partials"
import { TextareaField } from "@chatbotx.io/ui/components/form/textarea-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { Form, FormMessage } from "@chatbotx.io/ui/components/ui/form"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { Loader2Icon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useMemo } from "react"
import { useFieldArray } from "react-hook-form"
import { toast } from "sonner"
import type z from "zod"
import { ConditionEditor } from "../conditions/editor"
import { updateWebhookAction } from "./actions/update-webhook-action"
import { AddCondition } from "./add-condition"
import { AdsAttentionConditionSummary } from "./ads-attention-condition-summary"
import { BaseEditor } from "./base-editor"
import { MessagesConditionEditor } from "./messages-condition-editor"
import type { WebhookWithConditions } from "./schema"
import {
  type UpdateWebhookSchema,
  updateWebhookRequest,
} from "./schema/update-webhook-schema"

type UpdateWebhookFormProps = {
  workspaceId: string
  webhook: WebhookWithConditions
  storeSource?: StoreSource
}

/** Plain-language messages for the Messages condition's "pick at least one" rules, instead of the schema's raw ones. */
const messagesIssueMessage =
  (t: ReturnType<typeof useTranslations>) => (issue: z.core.$ZodRawIssue) => {
    if (issue.code !== "too_small") {
      return
    }
    const field = issue.path?.join(".") ?? ""
    if (field.endsWith("value.events")) {
      return t("webhooks.messages.events.required")
    }
    if (field.endsWith("value.inboxIds")) {
      return t("webhooks.messages.inboxes.required")
    }
  }

/** The editor of one condition; the adsAttention condition is shown read only (it is edited through the API). */
function ConditionBody({
  index,
  type,
}: {
  index: number
  type: UpdateWebhookSchema["conditions"][number]["type"]
}) {
  const parentName = `conditions.${index}`
  if (type === WEBHOOK_MESSAGES_CONDITION_TYPE) {
    return <MessagesConditionEditor parentName={parentName} />
  }
  if (type === WEBHOOK_ADS_ATTENTION_CONDITION_TYPE) {
    return <AdsAttentionConditionSummary parentName={parentName} />
  }
  return <ConditionEditor parentName={parentName} type={type} />
}

export default function UpdateWebhookForm(props: UpdateWebhookFormProps) {
  const { workspaceId, webhook, storeSource } = props
  const t = useTranslations()
  const router = useRouter()
  const resolver = useMemo(
    () => zodResolver(updateWebhookRequest, { error: messagesIssueMessage(t) }),
    [t],
  )

  const {
    form,
    handleSubmitWithAction,
    form: { control },
  } = useHookFormAction(
    updateWebhookAction.bind(null, workspaceId, webhook.id),
    resolver,
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.updatedSuccess", {
              feature: t("fields.webhook.label"),
            }),
          )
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
          conditions: (webhook.conditions || []).map((tc) => ({
            id: tc.id,
            type: tc.type,
            sourceId: tc.sourceId || undefined,
            operator: tc.operator || undefined,
            value: tc.value ? tc.value : undefined,
          })) as UpdateWebhookSchema["conditions"],
          url: webhook.url,
        },
      },
      errorMapProps: {},
    },
  )

  const {
    fields: conditions,
    append: appendConditions,
    remove: removeConditions,
  } = useFieldArray({
    control,
    name: "conditions",
  })

  return (
    <Form {...form}>
      <form className="flex flex-col gap-4" onSubmit={handleSubmitWithAction}>
        <Card>
          <CardContent className="flex flex-col gap-6 lg:flex-row lg:gap-10">
            {/* condition block */}
            <div className="flex flex-1 flex-col gap-4">
              <Label htmlFor="conditions">{t("trigger.when")}</Label>
              {conditions.map((condition, index) => (
                <BaseEditor
                  conditionType={condition.type}
                  // biome-ignore lint/suspicious/noArrayIndexKey: wip
                  key={index}
                  onRemove={() => removeConditions(index)}
                >
                  <ConditionBody index={index} type={condition.type} />
                </BaseEditor>
              ))}
              <FormMessage />
              <AddCondition
                hasMessagesCondition={conditions.some(
                  (condition) =>
                    condition.type === WEBHOOK_MESSAGES_CONDITION_TYPE,
                )}
                onAdd={(option) => {
                  const condition =
                    option.defaultFn() as UpdateWebhookSchema["conditions"][number]
                  appendConditions(condition)
                }}
                storeSource={storeSource}
              />
            </div>

            <div className="flex flex-1 flex-col gap-4">
              <Label>URL</Label>
              <TextareaField
                name="url"
                placeholder={t("fields.url.placeholder")}
              />
            </div>
          </CardContent>
        </Card>

        {/* Same fixed bottom bar as the inbound webhook editor. */}
        <div className="fixed inset-x-0 bottom-0 z-10 flex justify-end gap-2 border-t bg-background/95 px-4 py-3 backdrop-blur sm:start-auto">
          <Button
            onClick={() => router.push(`/space/${workspaceId}/webhooks`)}
            type="button"
            variant="ghost"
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
            {t("actions.save")}
          </Button>
        </div>
      </form>
    </Form>
  )
}
