"use client"

import {
  type ChannelType,
  COMMENT_REPLY_RULE_MENTIONS_MAX,
  COMMENT_REPLY_RULES_MAX,
  type CommentReplyRule,
  type CommentReplyRuleCondition,
  type CommentReplyType,
} from "@chatbotx.io/database/partials"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@chatbotx.io/ui/components/ui/form"
import { TagsInputField } from "@chatbotx.io/ui/components/ui/muhammada86/tags-input-field"
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, TrashIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useEffect, useRef } from "react"
import { useFieldArray, useFormContext, useWatch } from "react-hook-form"
import { CommentReplyEditor } from "./comment-reply-editor"
import { TestOnMessengerButton } from "./test-on-messenger-button"

type ConditionType = CommentReplyRuleCondition["type"]

const CONDITION_LABEL_KEYS = {
  keywords: "commentAutomation.replyRules.condition.keywords",
  phoneNumber: "commentAutomation.replyRules.condition.phoneNumber",
  mentions: "commentAutomation.replyRules.condition.mentions",
} as const satisfies Record<ConditionType, string>

/** What a condition holds when the user switches to its type. */
const EMPTY_CONDITION: Record<ConditionType, CommentReplyRuleCondition> = {
  keywords: { type: "keywords", keywords: [], match: "contain" },
  phoneNumber: { type: "phoneNumber" },
  mentions: { type: "mentions", minCount: 1 },
}

const newRule = (): CommentReplyRule => ({
  id: crypto.randomUUID(),
  condition: EMPTY_CONDITION.keywords,
  publicReply: { type: "text", value: "", values: [{ value: "" }] },
  privateReply: { type: "none", value: null },
})

type Props = {
  channel: ChannelType
  /** `null` where the post target cannot carry a public reply (Instagram Live). */
  publicReplyTypes: readonly CommentReplyType[] | null
  /** `null` on a channel with no private reply (Threads). */
  privateReplyTypes: readonly CommentReplyType[] | null
  /** Shows a Messenger test button on each rule once the automation is saved. */
  testOnMessenger?: { automationId?: string }
}

/**
 * Reply rules: groups of a condition (keywords, a phone number in the
 * comment, or at least N people tagged) and the replies sent when it matches.
 * Tried top to bottom; the first match answers, and the automation's default
 * reply below is used only when none does.
 */
export function ReplyRulesField({
  channel,
  publicReplyTypes,
  privateReplyTypes,
  testOnMessenger,
}: Props) {
  const t = useTranslations()
  const { control, formState } = useFormContext()
  const { fields, append, remove, move } = useFieldArray({
    control,
    name: "replyRules",
    // `id` is the rule's own stable id, part of the stored data — RHF must not
    // overwrite it with its key.
    keyName: "fieldKey",
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("commentAutomation.replyRules.title")}</CardTitle>
        <CardDescription>
          {t("commentAutomation.replyRules.description")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {fields.map((field, index) => (
          // Keyed by the field-array key, not the index: the editors inside
          // snapshot their content per form path (see `ReplyTextsField`).
          <div className="space-y-4 rounded-md border p-4" key={field.fieldKey}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-sm">
                {t("commentAutomation.replyRules.ruleLabel", {
                  number: index + 1,
                })}
              </span>
              <div className="flex gap-1">
                <Button
                  aria-label={t("commentAutomation.replyRules.moveUp")}
                  disabled={index === 0}
                  onClick={() => move(index, index - 1)}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <ArrowUpIcon className="h-4 w-4" />
                </Button>
                <Button
                  aria-label={t("commentAutomation.replyRules.moveDown")}
                  disabled={index === fields.length - 1}
                  onClick={() => move(index, index + 1)}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <ArrowDownIcon className="h-4 w-4" />
                </Button>
                <Button
                  aria-label={t("actions.delete")}
                  onClick={() => remove(index)}
                  size="icon"
                  type="button"
                  variant="ghost"
                >
                  <TrashIcon className="h-4 w-4" />
                </Button>
              </div>
            </div>

            <ReplyRuleCondition index={index} />

            {publicReplyTypes && (
              <CommentReplyEditor
                channel={channel}
                label={t("facebookCommentAutomation.publicReply")}
                multiText
                name={`replyRules.${index}.publicReply`}
                types={publicReplyTypes}
              />
            )}
            {privateReplyTypes && (
              <CommentReplyEditor
                action={
                  testOnMessenger ? (
                    <TestOnMessengerButton
                      automationId={testOnMessenger.automationId}
                      isDirty={formState.isDirty}
                      replyRuleId={(field as unknown as CommentReplyRule).id}
                    />
                  ) : undefined
                }
                channel={channel}
                label={t("facebookCommentAutomation.privateReply")}
                multiText={false}
                name={`replyRules.${index}.privateReply`}
                types={privateReplyTypes}
              />
            )}
          </div>
        ))}

        {fields.length < COMMENT_REPLY_RULES_MAX && (
          <Button
            onClick={() => append(newRule())}
            size="sm"
            type="button"
            variant="outline"
          >
            <PlusIcon className="h-4 w-4" />
            {t("commentAutomation.replyRules.add")}
          </Button>
        )}
        {fields.length > 0 && (
          <p className="text-muted-foreground text-sm">
            {t("commentAutomation.replyRules.defaultReplyHint")}
          </p>
        )}
      </CardContent>
    </Card>
  )
}

/** The condition half of one rule: its type and that type's input. */
function ReplyRuleCondition({ index }: { index: number }) {
  const t = useTranslations()
  const { control, setValue } = useFormContext()
  const path = `replyRules.${index}.condition`
  const type = useWatch({ control, name: `${path}.type` }) as ConditionType

  // Switching the type swaps the whole condition, so a `keywords` list never
  // lingers on a `phoneNumber` rule (the schema would reject it).
  const previousType = useRef(type)
  useEffect(() => {
    if (previousType.current !== type) {
      previousType.current = type
      setValue(path, EMPTY_CONDITION[type], {
        shouldDirty: true,
        shouldValidate: true,
      })
    }
  }, [type, path, setValue])

  const typeOptions = (
    Object.keys(CONDITION_LABEL_KEYS) as ConditionType[]
  ).map((value) => ({ label: t(CONDITION_LABEL_KEYS[value]), value }))

  return (
    <div className="flex items-start gap-2">
      <SelectField
        label={t("commentAutomation.replyRules.conditionType")}
        name={`${path}.type`}
        options={typeOptions}
        required
      />
      {type === "keywords" && (
        <>
          <SelectField
            label={t("commentAutomation.replyRules.match")}
            name={`${path}.match`}
            options={[
              {
                label: t("facebookCommentAutomation.keywordsType.contain"),
                value: "contain",
              },
              {
                label: t("facebookCommentAutomation.keywordsType.equal"),
                value: "equal",
              },
            ]}
            required
          />
          <div className="w-full">
            <FormField
              control={control}
              name={`${path}.keywords`}
              render={() => (
                <FormItem>
                  <FormLabel>
                    {t("facebookCommentAutomation.includeKeywords")}
                  </FormLabel>
                  <FormControl>
                    <TagsInputField
                      name={`${path}.keywords`}
                      placeholder={t(
                        "facebookCommentAutomation.keywordsPlaceholder",
                      )}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        </>
      )}
      {type === "mentions" && (
        <InputField
          label={t("commentAutomation.replyTo.mentionCount")}
          max={COMMENT_REPLY_RULE_MENTIONS_MAX}
          min={1}
          name={`${path}.minCount`}
          type="number"
        />
      )}
    </div>
  )
}
