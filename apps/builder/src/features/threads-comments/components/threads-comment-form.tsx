"use client"

import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { InputNumberField } from "@chatbotx.io/ui/components/form/input-number-field"
import { RadioGroupField } from "@chatbotx.io/ui/components/form/radio-group-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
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
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import type { UseFormReturn } from "react-hook-form"
import { useWatch } from "react-hook-form"
import { toast } from "sonner"
import { useAIAgentSelectOptions } from "@/features/ai-agents/hooks/use-ai-agents"
import { useFlowSelectOptions } from "@/features/flows/provider/flow-hook"
import { AIModerationField } from "@/features/shared/comment-automation/ai-moderation-field"
import {
  AutomationAccountField,
  useAccountChoiceMissing,
} from "@/features/shared/comment-automation/automation-account-field"
import { ExcludeKeywordsField } from "@/features/shared/comment-automation/exclude-keywords-field"
import { PhoneAndSaveOptionsField } from "@/features/shared/comment-automation/phone-and-save-options-field"
import { PostHashtagsField } from "@/features/shared/comment-automation/post-hashtags-field"
import { ReplyRulesField } from "@/features/shared/comment-automation/reply-rules-field"
import { ReplyTextsField } from "@/features/shared/comment-automation/reply-texts-field"
import { ReplyToField } from "@/features/shared/comment-automation/reply-to-field"
import { ScheduleField } from "@/features/shared/comment-automation/schedule-field"
import { useClearPostValueOnHashtagsSwitch } from "@/features/shared/comment-automation/use-clear-post-value-on-hashtags-switch"
import { LockedContent } from "@/features/templates/components/locked-editor"
import { useWorkspaceId } from "@/hooks/routing"
import { useThreadsPosts } from "../hooks/use-threads-posts"
import type { CreateThreadsCommentRequest } from "../schema/action"
import { SelectThreadsPostsDialog } from "./select-threads-posts-dialog"

type Props = {
  form: UseFormReturn<CreateThreadsCommentRequest>
  isSubmitting: boolean
  submitLabel: string
  onSubmit: (e: React.FormEvent) => void
  onCancel: () => void
}

export function ThreadsCommentForm({
  form,
  isSubmitting,
  submitLabel,
  onSubmit,
  onCancel,
}: Props) {
  const t = useTranslations()
  const flowOptions = useFlowSelectOptions()
  const { options: aiAgentOptions, isError: isAIAgentsError } =
    useAIAgentSelectOptions(useWorkspaceId())
  const replyType = useWatch({
    control: form.control,
    name: "publicReply.type",
  })
  const postType = useWatch({ control: form.control, name: "post.type" })
  const postValue =
    useWatch({ control: form.control, name: "post.value" }) ?? []
  const inboxId = useWatch({ control: form.control, name: "inboxId" })
  const accountChoiceMissing = useAccountChoiceMissing("threads")
  // Reads the picker's cached posts only; never fetches on its own.
  const { data: threadsPosts } = useThreadsPosts(useWorkspaceId(), {
    enabled: false,
  })
  const findPostOwner = (id: string) =>
    threadsPosts?.posts.find((post) => post.id === id)?.inboxId
  const [selectPostsOpen, setSelectPostsOpen] = useState(false)
  const includeKeywordsType = useWatch({
    control: form.control,
    name: "includeKeywords.type",
  })
  const replyAfterType = useWatch({
    control: form.control,
    name: "replyAfter.type",
  })
  const previousReplyType = useRef(replyType)

  const requiresDelayValue = ["seconds", "minutes", "hours"].includes(
    replyAfterType,
  )

  useEffect(() => {
    if (isAIAgentsError) {
      toast.error(t("fields.aiAgent.loadError"))
    }
  }, [isAIAgentsError, t])

  useClearPostValueOnHashtagsSwitch(postType, () =>
    form.setValue("post.value", [], { shouldDirty: true }),
  )

  useEffect(() => {
    if (postType === "all") {
      form.setValue("post.value", [], {
        shouldDirty: true,
        shouldValidate: true,
      })
    }
  }, [form, postType])

  const hideKeywords = useWatch({
    control: form.control,
    name: "hideComments.hasKeywords",
  })

  useEffect(() => {
    if (!hideKeywords) {
      form.setValue("hideComments.keywords", [], {
        shouldDirty: true,
        shouldValidate: true,
      })
    }
  }, [form, hideKeywords])

  useEffect(() => {
    // Neither `all` nor `mentions` reads keywords; a stale list would only
    // fail validation for a field the user can no longer see.
    if (includeKeywordsType === "all" || includeKeywordsType === "mentions") {
      form.setValue("includeKeywords.value", [], {
        shouldDirty: true,
        shouldValidate: true,
      })
    }
  }, [form, includeKeywordsType])

  useEffect(() => {
    const previous = previousReplyType.current
    if (replyType === "none") {
      form.setValue("publicReply.value", null, {
        shouldDirty: true,
        shouldValidate: true,
      })
    } else if (replyType !== previous) {
      form.setValue("publicReply.value", "", {
        shouldDirty: true,
        shouldValidate: true,
      })
    }
    previousReplyType.current = replyType
  }, [form, replyType])

  useEffect(() => {
    if (!requiresDelayValue) {
      form.setValue("replyAfter.value", 0, {
        shouldDirty: true,
        shouldValidate: true,
      })
    }
  }, [form, requiresDelayValue])

  return (
    <form
      className="m-auto flex w-full max-w-4xl flex-col gap-6"
      onSubmit={onSubmit}
    >
      <Card>
        <CardContent className="space-y-4 pt-6">
          <LockedContent>
            <InputField label={t("fields.name.label")} name="name" required />
          </LockedContent>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("threadsCommentAutomation.card.targeting")}</CardTitle>
          <CardDescription>
            {t("threadsCommentAutomation.publicOnlyNote")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <AutomationAccountField
            findTargetOwner={findPostOwner}
            targetField="post"
            type="threads"
          />
          <LockedContent className="flex flex-col gap-2 space-y-4">
            <RadioGroupField
              label={t("threadsCommentAutomation.trackCommentsOn")}
              name="post.type"
              options={[
                {
                  label: t("threadsCommentAutomation.postType.all"),
                  value: "all",
                },
                {
                  label: t("threadsCommentAutomation.postType.specificPosts"),
                  value: "postIds",
                },
                {
                  label: t("commentAutomation.postType.hashtags"),
                  value: "hashtags",
                },
              ]}
              orientation="horizontal"
              required
            />

            {postType === "postIds" ? (
              <FormField
                control={form.control}
                name="post.value"
                render={() => (
                  <FormItem>
                    <FormControl>
                      <Button
                        className="w-full"
                        onClick={() => setSelectPostsOpen(true)}
                        type="button"
                        variant="outline"
                      >
                        {t("threadsCommentAutomation.chooseSpecificPosts")}
                        {postValue.length > 0 && ` (${postValue.length})`}
                      </Button>
                    </FormControl>
                    <FormMessage />
                    <SelectThreadsPostsDialog
                      inboxId={inboxId}
                      onChange={(ids) =>
                        form.setValue("post.value", ids, {
                          shouldDirty: true,
                          shouldValidate: true,
                        })
                      }
                      onOpenChange={setSelectPostsOpen}
                      open={selectPostsOpen}
                      value={postValue}
                    />
                  </FormItem>
                )}
              />
            ) : null}

            {postType === "hashtags" && <PostHashtagsField />}

            <RadioGroupField
              description={t("threadsCommentAutomation.publicReplyDescription")}
              descriptionType="tooltip"
              label={t("threadsCommentAutomation.publicReply")}
              name="publicReply.type"
              options={[
                {
                  label: t("threadsCommentAutomation.replyType.text"),
                  value: "text",
                },
                {
                  label: t("threadsCommentAutomation.replyType.flow"),
                  value: "flow",
                },
                {
                  label: t("threadsCommentAutomation.replyType.AIAgent"),
                  value: "AIAgent",
                },
                {
                  label: t("threadsCommentAutomation.replyType.none"),
                  value: "none",
                },
              ]}
              orientation="horizontal"
              required
            />

            {replyType === "text" ? (
              <ReplyTextsField
                channel="threads"
                label={t("threadsCommentAutomation.replyMessage")}
                name="publicReply"
                placeholder={t("threadsCommentAutomation.replyMessage")}
              />
            ) : null}
            {replyType === "flow" ? (
              <ComboboxField
                label={t("threadsCommentAutomation.replyFlow")}
                name="publicReply.value"
                options={flowOptions}
                required
              />
            ) : null}
            {replyType === "AIAgent" ? (
              <ComboboxField
                label={t("threadsCommentAutomation.replyAIAgent")}
                name="publicReply.value"
                options={aiAgentOptions}
                required
              />
            ) : null}
          </LockedContent>
        </CardContent>
      </Card>
      <LockedContent>
        <ReplyRulesField
          channel={"threads"}
          privateReplyTypes={null}
          publicReplyTypes={["text", "flow", "AIAgent", "none"] as const}
        />
      </LockedContent>
      <LockedContent className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>{t("threadsCommentAutomation.card.filters")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <ReplyToField
              labels={{
                type: t("threadsCommentAutomation.includeKeywordsType"),
                keywords: t("threadsCommentAutomation.includeKeywords"),
                keywordsPlaceholder: t(
                  "threadsCommentAutomation.keywordsPlaceholder",
                ),
                all: t("threadsCommentAutomation.keywordsType.all"),
                equal: t("threadsCommentAutomation.keywordsType.equal"),
                contain: t("threadsCommentAutomation.keywordsType.contain"),
              }}
            />

            <ExcludeKeywordsField
              label={t("threadsCommentAutomation.excludeKeywords")}
              placeholder={t("threadsCommentAutomation.keywordsPlaceholder")}
            />

            <SwitchField
              label={t(
                "threadsCommentAutomation.options.replyToNewContactsOnly",
              )}
              name="options.replyToNewContactsOnly"
              required
            />
            <SwitchField
              label={t(
                "threadsCommentAutomation.options.replyOncePerUserPerPost",
              )}
              name="options.replyOncePerUserPerPost"
              required
            />
            <SwitchField
              label={t(
                "threadsCommentAutomation.options.replyToUsersWhoCommentedOnOtherPosts",
              )}
              name="options.replyToUsersWhoCommentedOnOtherPosts"
              required
            />
            <SwitchField
              label={t("threadsCommentAutomation.options.ignoreCommentReplies")}
              name="options.ignoreCommentReplies"
              required
            />
            <SwitchField
              description={t(
                "commentAutomation.onlyCommentsWithImage.descriptionText",
              )}
              descriptionType="tooltip"
              label={t("commentAutomation.onlyCommentsWithImage.label")}
              name="options.onlyCommentsWithImage"
            />
            <SwitchField
              description={t("commentAutomation.trackUserTags.descriptionText")}
              descriptionType="tooltip"
              label={t("commentAutomation.trackUserTags.label")}
              name="options.trackUserTags"
            />
            <PhoneAndSaveOptionsField supportsPrivateReply={false} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              {t("threadsCommentAutomation.card.replyTiming")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <SelectField
              label={t("threadsCommentAutomation.replyAfter")}
              name="replyAfter.type"
              options={[
                {
                  label: t(
                    "threadsCommentAutomation.replyAfterType.immediately",
                  ),
                  value: "immediately",
                },
                {
                  label: t("threadsCommentAutomation.replyAfterType.seconds"),
                  value: "seconds",
                },
                {
                  label: t("threadsCommentAutomation.replyAfterType.minutes"),
                  value: "minutes",
                },
                {
                  label: t("threadsCommentAutomation.replyAfterType.hours"),
                  value: "hours",
                },
                {
                  label: t(
                    "threadsCommentAutomation.replyAfterType.randomWithin3Minutes",
                  ),
                  value: "randomWithin3Minutes",
                },
                {
                  label: t(
                    "threadsCommentAutomation.replyAfterType.randomWithin5Minutes",
                  ),
                  value: "randomWithin5Minutes",
                },
                {
                  label: t(
                    "threadsCommentAutomation.replyAfterType.randomWithin10Minutes",
                  ),
                  value: "randomWithin10Minutes",
                },
                {
                  label: t(
                    "threadsCommentAutomation.replyAfterType.randomWithin20Minutes",
                  ),
                  value: "randomWithin20Minutes",
                },
                {
                  label: t(
                    "threadsCommentAutomation.replyAfterType.randomWithin30Minutes",
                  ),
                  value: "randomWithin30Minutes",
                },
                {
                  label: t(
                    "threadsCommentAutomation.replyAfterType.randomWithin60Minutes",
                  ),
                  value: "randomWithin60Minutes",
                },
              ]}
              required
            />
            {requiresDelayValue ? (
              <InputNumberField
                label={t("threadsCommentAutomation.replyAfterValue")}
                min={1}
                name="replyAfter.value"
                required
              />
            ) : null}
            <ScheduleField />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              {t("threadsCommentAutomation.card.hideComments")}
            </CardTitle>
            <CardDescription>
              {t("threadsCommentAutomation.hideCommentsDescription")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <SwitchField
              label={t("threadsCommentAutomation.hideComments.all")}
              name="hideComments.all"
              required
            />
            <SwitchField
              label={t("threadsCommentAutomation.hideComments.hasPhoneNumber")}
              name="hideComments.hasPhoneNumber"
              required
            />
            <SwitchField
              label={t("threadsCommentAutomation.hideComments.hasLink")}
              name="hideComments.hasLink"
              required
            />
            <SwitchField
              label={t("commentAutomation.hideComments.hasGif")}
              name="hideComments.hasGif"
              required
            />
            <SwitchField
              label={t("commentAutomation.hideComments.hasEmoji")}
              name="hideComments.hasEmoji"
              required
            />
            <SwitchField
              label={t("threadsCommentAutomation.hideComments.hasKeywords")}
              name="hideComments.hasKeywords"
              required
            />
            {hideKeywords ? (
              <FormField
                control={form.control}
                name="hideComments.keywords"
                render={() => (
                  <FormItem>
                    <FormLabel>
                      {t("threadsCommentAutomation.hideComments.keywords")}
                    </FormLabel>
                    <FormControl>
                      <TagsInputField
                        name="hideComments.keywords"
                        placeholder={t(
                          "threadsCommentAutomation.keywordsPlaceholder",
                        )}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            ) : null}
            <SelectField
              label={t(
                "threadsCommentAutomation.hideComments.showCommentsAfter",
              )}
              name="hideComments.showCommentsAfter"
              options={[
                {
                  label: t("threadsCommentAutomation.showCommentsAfter.none"),
                  value: "none",
                },
                ...(
                  [
                    "6h",
                    "12h",
                    "1d",
                    "2d",
                    "3d",
                    "4d",
                    "5d",
                    "6d",
                    "7d",
                    "8d",
                    "9d",
                    "10d",
                  ] as const
                ).map((value) => ({ label: value, value })),
              ]}
              required
            />
            <AIModerationField canDelete={false} />
          </CardContent>
        </Card>
      </LockedContent>

      <div className="flex items-center justify-end gap-2">
        <button
          className="rounded-md border px-4 py-2 text-sm"
          onClick={onCancel}
          type="button"
        >
          {t("actions.cancel")}
        </button>
        <button
          className="rounded-md bg-primary px-4 py-2 text-primary-foreground text-sm"
          disabled={isSubmitting || accountChoiceMissing}
          type="submit"
        >
          {submitLabel}
        </button>
      </div>
    </form>
  )
}
