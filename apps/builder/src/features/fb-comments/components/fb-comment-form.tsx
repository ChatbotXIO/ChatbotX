"use client"

import { isLiveCommentAutomation } from "@chatbotx.io/database/partials"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { RadioGroupField } from "@chatbotx.io/ui/components/form/radio-group-field"
import { SelectField } from "@chatbotx.io/ui/components/form/select-field"
import { SwitchField } from "@chatbotx.io/ui/components/form/switch-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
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
import { useEffect, useState } from "react"
import type { UseFormReturn } from "react-hook-form"
import { useWatch } from "react-hook-form"
import { toast } from "sonner"
import { TiptapEditorField } from "@/components/tiptap/tiptap-editor-field"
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
import { TestOnMessengerButton } from "@/features/shared/comment-automation/test-on-messenger-button"
import { useClearPostValueOnHashtagsSwitch } from "@/features/shared/comment-automation/use-clear-post-value-on-hashtags-switch"
import { LockedContent } from "@/features/templates/components/locked-editor"
import { useWorkspaceId } from "@/hooks/routing"
import { useFbCommentPostsStore } from "../provider/fb-comment-posts-store-context"
import type { CreateFbCommentRequest } from "../schema/action"
import { SelectFacebookPostsDialog } from "./select-facebook-posts-dialog"

type FbCommentFormValues = CreateFbCommentRequest

type FbCommentFormProps = {
  form: UseFormReturn<FbCommentFormValues>
  onSubmit: (e: React.FormEvent) => void
  isSubmitting: boolean
  onCancel: () => void
  submitLabel: string
  /** The saved automation, for the Messenger test button; absent while creating. */
  automationId?: string
}

export function FbCommentForm({
  form,
  onSubmit,
  isSubmitting,
  onCancel,
  submitLabel,
  automationId,
}: FbCommentFormProps) {
  const t = useTranslations()
  const flowOptions = useFlowSelectOptions()
  const { options: aiAgentOptions, isError: isAIAgentsError } =
    useAIAgentSelectOptions(useWorkspaceId())

  useEffect(() => {
    if (isAIAgentsError) {
      toast.error(t("fields.aiAgent.loadError"))
    }
  }, [isAIAgentsError, t])

  const [selectPostsOpen, setSelectPostsOpen] = useState(false)

  const postType = useWatch({ control: form.control, name: "post.type" })
  const postValue = useWatch({ control: form.control, name: "post.value" })
  const inboxId = useWatch({ control: form.control, name: "inboxId" })
  const accountChoiceMissing = useAccountChoiceMissing("messenger")
  const publishedPosts = useFbCommentPostsStore((s) => s.publishedPosts)
  const adsPosts = useFbCommentPostsStore((s) => s.adsPosts)
  const reelsPosts = useFbCommentPostsStore((s) => s.reelsPosts)
  const findPostOwner = (id: string) =>
    [...publishedPosts, ...adsPosts, ...reelsPosts].find(
      (post) => post.id === id,
    )?.inboxId
  // A Live automation answers every live broadcast, so there is no post to
  // target — the card keeps only the replies.
  const isLive = isLiveCommentAutomation({ type: postType })

  const privateReplyType = useWatch({
    control: form.control,
    name: "privateReply.type",
  })
  const publicReplyType = useWatch({
    control: form.control,
    name: "publicReply.type",
  })
  const replyAfterType = useWatch({
    control: form.control,
    name: "replyAfter.type",
  })
  const hideCommentsKeywords = useWatch({
    control: form.control,
    name: "hideComments.hasKeywords",
  })

  const replyTypeOptions = [
    { label: t("facebookCommentAutomation.replyType.text"), value: "text" },
    { label: t("facebookCommentAutomation.replyType.flow"), value: "flow" },
    {
      label: t("facebookCommentAutomation.replyType.AIAgent"),
      value: "AIAgent",
    },
    { label: t("facebookCommentAutomation.replyType.none"), value: "none" },
  ]

  const postTypeOptions = [
    { label: t("facebookCommentAutomation.postType.all"), value: "all" },
    {
      label: t("facebookCommentAutomation.postType.specificPosts"),
      value: "postIds",
    },
    { label: t("commentAutomation.postType.hashtags"), value: "hashtags" },
  ]

  useClearPostValueOnHashtagsSwitch(postType, () =>
    form.setValue("post.value", [], { shouldDirty: true }),
  )

  const replyAfterTypeOptions = [
    {
      label: t("facebookCommentAutomation.replyAfterType.immediately"),
      value: "immediately",
    },
    {
      label: t("facebookCommentAutomation.replyAfterType.seconds"),
      value: "seconds",
    },
    {
      label: t("facebookCommentAutomation.replyAfterType.minutes"),
      value: "minutes",
    },
    {
      label: t("facebookCommentAutomation.replyAfterType.hours"),
      value: "hours",
    },
    {
      label: t("facebookCommentAutomation.replyAfterType.randomWithin3Minutes"),
      value: "randomWithin3Minutes",
    },
    {
      label: t("facebookCommentAutomation.replyAfterType.randomWithin5Minutes"),
      value: "randomWithin5Minutes",
    },
    {
      label: t(
        "facebookCommentAutomation.replyAfterType.randomWithin10Minutes",
      ),
      value: "randomWithin10Minutes",
    },
    {
      label: t(
        "facebookCommentAutomation.replyAfterType.randomWithin20Minutes",
      ),
      value: "randomWithin20Minutes",
    },
    {
      label: t(
        "facebookCommentAutomation.replyAfterType.randomWithin30Minutes",
      ),
      value: "randomWithin30Minutes",
    },
    {
      label: t(
        "facebookCommentAutomation.replyAfterType.randomWithin60Minutes",
      ),
      value: "randomWithin60Minutes",
    },
  ]

  const showCommentsAfterOptions = [
    {
      label: t("facebookCommentAutomation.showCommentsAfter.none"),
      value: "none",
    },
    { label: "6h", value: "6h" },
    { label: "12h", value: "12h" },
    { label: "1d", value: "1d" },
    { label: "2d", value: "2d" },
    { label: "3d", value: "3d" },
    { label: "4d", value: "4d" },
    { label: "5d", value: "5d" },
    { label: "6d", value: "6d" },
    { label: "7d", value: "7d" },
    { label: "8d", value: "8d" },
    { label: "9d", value: "9d" },
    { label: "10d", value: "10d" },
  ]

  const needsReplyAfterValue = ["seconds", "minutes", "hours"].includes(
    replyAfterType,
  )

  return (
    <form
      className="m-auto flex w-full max-w-200 flex-col gap-6"
      onSubmit={onSubmit}
    >
      <LockedContent>
        <InputField label={t("fields.name.label")} name="name" required />
      </LockedContent>

      <Card>
        <CardHeader>
          <CardTitle>
            {isLive
              ? t("commentAutomation.card.reply")
              : t("facebookCommentAutomation.card.targeting")}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 space-y-4">
          <AutomationAccountField
            findTargetOwner={findPostOwner}
            targetField="post"
            type="messenger"
          />
          <LockedContent className="flex flex-col gap-2 space-y-4">
            {!isLive && (
              <RadioGroupField
                description={t(
                  "facebookCommentAutomation.trackCommentsOnDescription",
                )}
                descriptionType="tooltip"
                label={t("facebookCommentAutomation.trackCommentsOn")}
                name="post.type"
                options={postTypeOptions}
                orientation="horizontal"
                required
              />
            )}

            {postType === "postIds" && (
              <>
                <Button
                  onClick={() => setSelectPostsOpen(true)}
                  type="button"
                  variant="outline"
                >
                  {t("facebookCommentAutomation.chooseSpecificPosts")}
                  {postValue.length > 0 && ` (${postValue.length})`}
                </Button>
                <SelectFacebookPostsDialog
                  inboxId={inboxId}
                  onChange={(ids) =>
                    form.setValue("post.value", ids, { shouldValidate: true })
                  }
                  onOpenChange={setSelectPostsOpen}
                  open={selectPostsOpen}
                  value={postValue}
                />
              </>
            )}

            {postType === "hashtags" && <PostHashtagsField />}

            <div className="flex flex-col gap-2 space-y-2">
              <RadioGroupField
                description={t(
                  "facebookCommentAutomation.privateReplyDescription",
                )}
                descriptionType="tooltip"
                label={t("facebookCommentAutomation.privateReply")}
                name="privateReply.type"
                options={replyTypeOptions}
                orientation="horizontal"
                required
              />
              {privateReplyType === "text" && (
                <TiptapEditorField
                  channels={["messenger"]}
                  includeBotFieldVariables
                  label={t("facebookCommentAutomation.replyMessage")}
                  name="privateReply.value"
                  placeholder={t(
                    "facebookCommentAutomation.replyMessagePlaceholder",
                  )}
                  required
                />
              )}
              {privateReplyType === "flow" && (
                <ComboboxField
                  emptyText={t("actions.noRecordFound")}
                  label={t("fields.flow.label")}
                  name="privateReply.value"
                  options={flowOptions}
                  placeholder={t("actions.pleaseSelect")}
                  required
                />
              )}
              {privateReplyType === "AIAgent" && (
                <ComboboxField
                  emptyText={t("actions.noRecordFound")}
                  label={t("fields.aiAgent.label")}
                  name="privateReply.value"
                  options={aiAgentOptions}
                  placeholder={t("actions.pleaseSelect")}
                  required
                />
              )}
              {(privateReplyType === "text" || privateReplyType === "flow") && (
                <div>
                  <TestOnMessengerButton
                    automationId={automationId}
                    isDirty={form.formState.isDirty}
                  />
                </div>
              )}
            </div>

            <div className="flex flex-col gap-2 space-y-2">
              <RadioGroupField
                description={t(
                  "facebookCommentAutomation.publicReplyDescription",
                )}
                descriptionType="tooltip"
                label={t("facebookCommentAutomation.publicReply")}
                name="publicReply.type"
                options={replyTypeOptions}
                orientation="horizontal"
                required
              />
              {publicReplyType === "text" && (
                <ReplyTextsField
                  channel="messenger"
                  label={t("facebookCommentAutomation.replyMessage")}
                  name="publicReply"
                  placeholder={t(
                    "facebookCommentAutomation.replyMessagePlaceholder",
                  )}
                />
              )}
              {publicReplyType === "flow" && (
                <ComboboxField
                  emptyText={t("actions.noRecordFound")}
                  label={t("fields.flow.label")}
                  name="publicReply.value"
                  options={flowOptions}
                  placeholder={t("actions.pleaseSelect")}
                  required
                />
              )}
              {publicReplyType === "AIAgent" && (
                <ComboboxField
                  emptyText={t("actions.noRecordFound")}
                  label={t("fields.aiAgent.label")}
                  name="publicReply.value"
                  options={aiAgentOptions}
                  placeholder={t("actions.pleaseSelect")}
                  required
                />
              )}
            </div>
          </LockedContent>
        </CardContent>
      </Card>
      <LockedContent>
        <ReplyRulesField
          channel={"messenger"}
          privateReplyTypes={["text", "flow", "AIAgent", "none"] as const}
          publicReplyTypes={["text", "flow", "AIAgent", "none"] as const}
          testOnMessenger={{ automationId }}
        />
      </LockedContent>
      <LockedContent className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>{t("facebookCommentAutomation.card.filters")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <ReplyToField
              labels={{
                type: t("facebookCommentAutomation.includeKeywordsType"),
                typeDescription: t(
                  "facebookCommentAutomation.includeKeywordsTypeDescription",
                ),
                keywords: t("facebookCommentAutomation.includeKeywords"),
                keywordsPlaceholder: t(
                  "facebookCommentAutomation.keywordsPlaceholder",
                ),
                all: t("facebookCommentAutomation.keywordsType.all"),
                equal: t("facebookCommentAutomation.keywordsType.equal"),
                contain: t("facebookCommentAutomation.keywordsType.contain"),
              }}
            />

            <ExcludeKeywordsField
              description={t(
                "facebookCommentAutomation.excludeKeywordsDescription",
              )}
              label={t("facebookCommentAutomation.excludeKeywords")}
              placeholder={t("facebookCommentAutomation.keywordsPlaceholder")}
            />

            <div className="space-y-3 border-t pt-4">
              <SwitchField
                description={t(
                  "facebookCommentAutomation.options.replyToNewContactsOnlyDescription",
                )}
                descriptionType="tooltip"
                label={t(
                  "facebookCommentAutomation.options.replyToNewContactsOnly",
                )}
                name="options.replyToNewContactsOnly"
                required
              />
              <SwitchField
                description={t(
                  "facebookCommentAutomation.options.replyOncePerUserPerPostDescription",
                )}
                descriptionType="tooltip"
                label={t(
                  "facebookCommentAutomation.options.replyOncePerUserPerPost",
                )}
                name="options.replyOncePerUserPerPost"
                required
              />
              <SwitchField
                description={t(
                  "facebookCommentAutomation.options.likeUserCommentDescription",
                )}
                descriptionType="tooltip"
                label={t("facebookCommentAutomation.options.likeUserComment")}
                name="options.likeUserComment"
                required
              />
              <SwitchField
                description={t(
                  "facebookCommentAutomation.options.replyToUsersWhoCommentedOnOtherPostsDescription",
                )}
                descriptionType="tooltip"
                label={t(
                  "facebookCommentAutomation.options.replyToUsersWhoCommentedOnOtherPosts",
                )}
                name="options.replyToUsersWhoCommentedOnOtherPosts"
                required
              />
              <SwitchField
                description={t(
                  "facebookCommentAutomation.options.ignoreCommentRepliesDescription",
                )}
                descriptionType="tooltip"
                label={t(
                  "facebookCommentAutomation.options.ignoreCommentReplies",
                )}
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
                required
              />
              <SwitchField
                description={t(
                  "facebookCommentAutomation.options.trackUserTagsDescription",
                )}
                descriptionType="tooltip"
                label={t("facebookCommentAutomation.options.trackUserTags")}
                name="options.trackUserTags"
                required
              />
            </div>
            <PhoneAndSaveOptionsField supportsPrivateReply={true} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              {t("facebookCommentAutomation.card.replyTiming")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <SelectField
              label={t("facebookCommentAutomation.replyAfter")}
              name="replyAfter.type"
              options={replyAfterTypeOptions}
              required
            />
            {needsReplyAfterValue && (
              <InputField
                label={t("facebookCommentAutomation.replyAfterValue")}
                min={1}
                name="replyAfter.value"
                type="number"
              />
            )}
            <ScheduleField />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>
              {t("facebookCommentAutomation.card.hideComments")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <SwitchField
              label={t("facebookCommentAutomation.hideComments.all")}
              name="hideComments.all"
              required
            />
            <SwitchField
              label={t("facebookCommentAutomation.hideComments.hasPhoneNumber")}
              name="hideComments.hasPhoneNumber"
              required
            />
            <SwitchField
              label={t("facebookCommentAutomation.hideComments.hasImage")}
              name="hideComments.hasImage"
              required
            />
            <SwitchField
              label={t("facebookCommentAutomation.hideComments.hasVideo")}
              name="hideComments.hasVideo"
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
              label={t("facebookCommentAutomation.hideComments.hasLink")}
              name="hideComments.hasLink"
              required
            />
            <SwitchField
              label={t("facebookCommentAutomation.hideComments.hasKeywords")}
              name="hideComments.hasKeywords"
              required
            />
            {hideCommentsKeywords && (
              <FormField
                control={form.control}
                name="hideComments.keywords"
                render={() => (
                  <FormItem>
                    <FormLabel>
                      {t("facebookCommentAutomation.hideComments.keywords")}
                    </FormLabel>
                    <FormControl>
                      <TagsInputField
                        name="hideComments.keywords"
                        placeholder={t(
                          "facebookCommentAutomation.keywordsPlaceholder",
                        )}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
            <SelectField
              label={t(
                "facebookCommentAutomation.hideComments.showCommentsAfter",
              )}
              name="hideComments.showCommentsAfter"
              options={showCommentsAfterOptions}
              required
            />
            <AIModerationField canDelete={true} />
          </CardContent>
        </Card>
      </LockedContent>

      <div className="flex justify-end gap-2">
        <Button onClick={onCancel} type="button" variant="ghost">
          {t("actions.cancel")}
        </Button>
        <Button
          disabled={
            !form.formState.isValid || isSubmitting || accountChoiceMissing
          }
          type="submit"
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}
