"use client"

import {
  isLiveCommentAutomation,
  liveCommentCapabilities,
} from "@chatbotx.io/database/partials"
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
import { useClearPostValueOnHashtagsSwitch } from "@/features/shared/comment-automation/use-clear-post-value-on-hashtags-switch"
import { LockedContent } from "@/features/templates/components/locked-editor"
import { useWorkspaceId } from "@/hooks/routing"
import { useIgCommentPostsStore } from "../provider/ig-comment-posts-store-context"
import type { CreateIgCommentRequest, IgCommentVariant } from "../schema/action"
import { SelectInstagramPostsDialog } from "./select-instagram-posts-dialog"

type IgCommentFormValues = CreateIgCommentRequest

type IgCommentFormProps = {
  form: UseFormReturn<IgCommentFormValues>
  variant: IgCommentVariant
  onSubmit: (e: React.FormEvent) => void
  isSubmitting: boolean
  onCancel: () => void
  submitLabel: string
}

export function IgCommentForm({
  form,
  variant,
  onSubmit,
  isSubmitting,
  onCancel,
  submitLabel,
}: IgCommentFormProps) {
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
  const likeUserCommentStored = useWatch({
    control: form.control,
    name: "options.likeUserComment",
  })
  const accountChoiceMissing = useAccountChoiceMissing(variant)
  const instagramPosts = useIgCommentPostsStore((s) => s.posts)
  const findPostOwner = (id: string) =>
    instagramPosts.find((post) => post.id === id)?.inboxId
  // A Live automation answers every live broadcast, so there is no post to
  // target. Instagram Live is also private-reply-only (no public reply, like,
  // hide or reply delay — see `liveCommentCapabilities`), and the service pins
  // the same fields off, so hiding them here never hides a live setting.
  const isLive = isLiveCommentAutomation({ type: postType })
  const capabilities = isLive ? liveCommentCapabilities(variant) : null
  const showPublicReply = capabilities?.publicReply ?? true
  const showLikeComment = capabilities?.likeComment ?? true
  const showHideComments = capabilities?.hideComments ?? true
  const showReplyTiming = capabilities?.replyDelay ?? true
  const showCommentReplies = capabilities?.commentReplies ?? true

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
    { label: t("instagramCommentAutomation.replyType.text"), value: "text" },
    { label: t("instagramCommentAutomation.replyType.flow"), value: "flow" },
    {
      label: t("instagramCommentAutomation.replyType.AIAgent"),
      value: "AIAgent",
    },
    { label: t("instagramCommentAutomation.replyType.none"), value: "none" },
  ]

  const postTypeOptions = [
    { label: t("instagramCommentAutomation.postType.all"), value: "all" },
    {
      label: t("instagramCommentAutomation.postType.specificPosts"),
      value: "postIds",
    },
    { label: t("commentAutomation.postType.hashtags"), value: "hashtags" },
  ]

  useClearPostValueOnHashtagsSwitch(postType, () =>
    form.setValue("post.value", [], { shouldDirty: true }),
  )

  const replyAfterTypeOptions = [
    {
      label: t("instagramCommentAutomation.replyAfterType.immediately"),
      value: "immediately",
    },
    {
      label: t("instagramCommentAutomation.replyAfterType.seconds"),
      value: "seconds",
    },
    {
      label: t("instagramCommentAutomation.replyAfterType.minutes"),
      value: "minutes",
    },
    {
      label: t("instagramCommentAutomation.replyAfterType.hours"),
      value: "hours",
    },
    {
      label: t(
        "instagramCommentAutomation.replyAfterType.randomWithin3Minutes",
      ),
      value: "randomWithin3Minutes",
    },
    {
      label: t(
        "instagramCommentAutomation.replyAfterType.randomWithin5Minutes",
      ),
      value: "randomWithin5Minutes",
    },
    {
      label: t(
        "instagramCommentAutomation.replyAfterType.randomWithin10Minutes",
      ),
      value: "randomWithin10Minutes",
    },
    {
      label: t(
        "instagramCommentAutomation.replyAfterType.randomWithin20Minutes",
      ),
      value: "randomWithin20Minutes",
    },
    {
      label: t(
        "instagramCommentAutomation.replyAfterType.randomWithin30Minutes",
      ),
      value: "randomWithin30Minutes",
    },
    {
      label: t(
        "instagramCommentAutomation.replyAfterType.randomWithin60Minutes",
      ),
      value: "randomWithin60Minutes",
    },
  ]

  const showCommentsAfterOptions = [
    {
      label: t("instagramCommentAutomation.showCommentsAfter.none"),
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
              : t("instagramCommentAutomation.card.targeting")}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 space-y-4">
          <AutomationAccountField
            findTargetOwner={findPostOwner}
            targetField="post"
            type={variant}
          />
          <LockedContent className="flex flex-col gap-2 space-y-4">
            {isLive ? (
              <p className="text-muted-foreground text-sm">
                {t("instagramCommentAutomation.liveReplyNote")}
              </p>
            ) : (
              <RadioGroupField
                description={t(
                  "instagramCommentAutomation.trackCommentsOnDescription",
                )}
                descriptionType="tooltip"
                label={t("instagramCommentAutomation.trackCommentsOn")}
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
                  {t("instagramCommentAutomation.chooseSpecificPosts")}
                  {postValue.length > 0 && ` (${postValue.length})`}
                </Button>
                <SelectInstagramPostsDialog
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
                  "instagramCommentAutomation.privateReplyDescription",
                )}
                descriptionType="tooltip"
                label={t("instagramCommentAutomation.privateReply")}
                name="privateReply.type"
                options={replyTypeOptions}
                orientation="horizontal"
                required
              />
              {privateReplyType === "text" && (
                <TiptapEditorField
                  channels={["instagram"]}
                  includeBotFieldVariables
                  label={t("instagramCommentAutomation.replyMessage")}
                  name="privateReply.value"
                  placeholder={t(
                    "instagramCommentAutomation.replyMessagePlaceholder",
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
            </div>

            {showPublicReply && (
              <div className="flex flex-col gap-2 space-y-2">
                <RadioGroupField
                  description={t(
                    "instagramCommentAutomation.publicReplyDescription",
                  )}
                  descriptionType="tooltip"
                  label={t("instagramCommentAutomation.publicReply")}
                  name="publicReply.type"
                  options={replyTypeOptions}
                  orientation="horizontal"
                  required
                />
                {publicReplyType === "text" && (
                  <ReplyTextsField
                    channel="instagram"
                    label={t("instagramCommentAutomation.replyMessage")}
                    name="publicReply"
                    placeholder={t(
                      "instagramCommentAutomation.replyMessagePlaceholder",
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
            )}
          </LockedContent>
        </CardContent>
      </Card>
      <LockedContent>
        <ReplyRulesField
          channel={"instagram"}
          privateReplyTypes={["text", "flow", "AIAgent", "none"] as const}
          publicReplyTypes={
            showPublicReply
              ? (["text", "flow", "AIAgent", "none"] as const)
              : null
          }
        />
      </LockedContent>
      <LockedContent className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>
              {t("instagramCommentAutomation.card.filters")}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <ReplyToField
              labels={{
                type: t("instagramCommentAutomation.includeKeywordsType"),
                typeDescription: t(
                  "instagramCommentAutomation.includeKeywordsTypeDescription",
                ),
                keywords: t("instagramCommentAutomation.includeKeywords"),
                keywordsPlaceholder: t(
                  "instagramCommentAutomation.keywordsPlaceholder",
                ),
                all: t("instagramCommentAutomation.keywordsType.all"),
                equal: t("instagramCommentAutomation.keywordsType.equal"),
                contain: t("instagramCommentAutomation.keywordsType.contain"),
              }}
            />

            <ExcludeKeywordsField
              description={t(
                "instagramCommentAutomation.excludeKeywordsDescription",
              )}
              label={t("instagramCommentAutomation.excludeKeywords")}
              placeholder={t("instagramCommentAutomation.keywordsPlaceholder")}
            />

            <div className="space-y-3 border-t pt-4">
              <SwitchField
                description={t(
                  "instagramCommentAutomation.options.replyToNewContactsOnlyDescription",
                )}
                descriptionType="tooltip"
                label={t(
                  "instagramCommentAutomation.options.replyToNewContactsOnly",
                )}
                name="options.replyToNewContactsOnly"
                required
              />
              <SwitchField
                description={t(
                  "instagramCommentAutomation.options.replyOncePerUserPerPostDescription",
                )}
                descriptionType="tooltip"
                label={t(
                  "instagramCommentAutomation.options.replyOncePerUserPerPost",
                )}
                name="options.replyOncePerUserPerPost"
                required
              />
              {/* Neither Instagram connection can like a comment (the endpoint is
                not in Meta's reference), so the option is never offered. A rule
                saved with it on keeps the flag and shows it as unavailable until
                the owner turns it off; the worker skips the like at runtime. */}
              {likeUserCommentStored && showLikeComment && (
                <SwitchField
                  description={t(
                    "instagramCommentAutomation.options.likeUserCommentUnavailable",
                  )}
                  label={t(
                    "instagramCommentAutomation.options.likeUserComment",
                  )}
                  name="options.likeUserComment"
                  required
                />
              )}
              <SwitchField
                description={t(
                  "instagramCommentAutomation.options.replyToUsersWhoCommentedOnOtherPostsDescription",
                )}
                descriptionType="tooltip"
                label={t(
                  "instagramCommentAutomation.options.replyToUsersWhoCommentedOnOtherPosts",
                )}
                name="options.replyToUsersWhoCommentedOnOtherPosts"
                required
              />
              {showCommentReplies && (
                <SwitchField
                  description={t(
                    "instagramCommentAutomation.options.ignoreCommentRepliesDescription",
                  )}
                  descriptionType="tooltip"
                  label={t(
                    "instagramCommentAutomation.options.ignoreCommentReplies",
                  )}
                  name="options.ignoreCommentReplies"
                  required
                />
              )}
              <SwitchField
                description={t(
                  "instagramCommentAutomation.options.trackUserTagsDescription",
                )}
                descriptionType="tooltip"
                label={t("instagramCommentAutomation.options.trackUserTags")}
                name="options.trackUserTags"
                required
              />
            </div>
            <PhoneAndSaveOptionsField supportsPrivateReply={true} />
          </CardContent>
        </Card>

        {showReplyTiming && (
          <Card>
            <CardHeader>
              <CardTitle>
                {t("instagramCommentAutomation.card.replyTiming")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <SelectField
                label={t("instagramCommentAutomation.replyAfter")}
                name="replyAfter.type"
                options={replyAfterTypeOptions}
                required
              />
              {needsReplyAfterValue && (
                <InputField
                  label={t("instagramCommentAutomation.replyAfterValue")}
                  min={1}
                  name="replyAfter.value"
                  type="number"
                />
              )}
              <ScheduleField />
            </CardContent>
          </Card>
        )}

        {showHideComments && (
          <Card>
            <CardHeader>
              <CardTitle>
                {t("instagramCommentAutomation.card.hideComments")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <SwitchField
                label={t("instagramCommentAutomation.hideComments.all")}
                name="hideComments.all"
                required
              />
              <SwitchField
                label={t(
                  "instagramCommentAutomation.hideComments.hasPhoneNumber",
                )}
                name="hideComments.hasPhoneNumber"
                required
              />
              <SwitchField
                label={t("instagramCommentAutomation.hideComments.hasLink")}
                name="hideComments.hasLink"
                required
              />
              <SwitchField
                label={t("commentAutomation.hideComments.hasEmoji")}
                name="hideComments.hasEmoji"
                required
              />
              <SwitchField
                label={t("instagramCommentAutomation.hideComments.hasKeywords")}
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
                        {t("instagramCommentAutomation.hideComments.keywords")}
                      </FormLabel>
                      <FormControl>
                        <TagsInputField
                          name="hideComments.keywords"
                          placeholder={t(
                            "instagramCommentAutomation.keywordsPlaceholder",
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
                  "instagramCommentAutomation.hideComments.showCommentsAfter",
                )}
                name="hideComments.showCommentsAfter"
                options={showCommentsAfterOptions}
                required
              />
              <AIModerationField canDelete={true} />
            </CardContent>
          </Card>
        )}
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
