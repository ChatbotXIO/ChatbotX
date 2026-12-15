"use client"

import { normalizeReplyTexts } from "@chatbotx.io/database/partials"

import { Form } from "@chatbotx.io/ui/components/ui/form"
import { zodResolver } from "@hookform/resolvers/zod"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { type Resolver, type UseFormReturn, useForm } from "react-hook-form"
import { toast } from "sonner"
import { withAIModerationDefaults } from "@/features/shared/comment-automation/lib/ai-moderation-defaults"
import { refinePostHashtags } from "@/features/shared/comment-automation/lib/post-hashtags-validation"
import { updateIgCommentAction } from "../actions/update-ig-comment.action"
import {
  type CreateIgCommentRequest,
  createIgCommentRequest,
  type IgCommentVariant,
} from "../schema/action"
import type { IgCommentResource } from "../schema/resource"
import { IgCommentForm } from "./ig-comment-form"

export function EditIgCommentForm({
  workspaceId,
  initialData,
}: {
  workspaceId: string
  initialData: IgCommentResource
}) {
  const t = useTranslations()
  const router = useRouter()
  const variant = initialData.type as IgCommentVariant

  const form = useForm<CreateIgCommentRequest>({
    resolver: zodResolver(
      createIgCommentRequest.superRefine(
        refinePostHashtags(t("commentAutomation.postHashtags.required")),
      ),
    ) as Resolver<CreateIgCommentRequest>,
    mode: "onChange",
    defaultValues: {
      name: initialData.name,
      inboxId: initialData.inboxId,
      type: variant,
      folderId: initialData.folderId ?? undefined,
      post: initialData.post,
      privateReply: initialData.privateReply,
      // Normalized on read, not passed through: an automation saved before
      // multi-text carries only `value`, and the field array would render an
      // empty list — the text that is live right now would vanish from the
      // screen.
      publicReply: normalizeReplyTexts(initialData.publicReply),
      includeKeywords: initialData.includeKeywords,
      excludeKeywords: initialData.excludeKeywords,
      excludeKeywordsType: initialData.excludeKeywordsType,
      options: initialData.options,
      hideComments: {
        ...initialData.hideComments,
        aiModeration: withAIModerationDefaults(
          initialData.hideComments.aiModeration,
        ),
      },
      replyAfter: initialData.replyAfter,
      replyRules: initialData.replyRules.map((rule) => ({
        ...rule,
        publicReply: normalizeReplyTexts(rule.publicReply),
      })),
      startTime: initialData.startTime,
      endTime: initialData.endTime,
    },
  })

  const { execute, isPending } = useAction(
    updateIgCommentAction.bind(null, workspaceId, initialData.id),
    {
      onSuccess: () => {
        toast.success(
          t("messages.updatedSuccess", {
            feature: t("instagramCommentAutomation.title"),
          }),
        )
        router.refresh()
      },
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
    },
  )

  const handleSubmit = form.handleSubmit((data) => execute(data))

  // `replyAfter.value`'s z.coerce.number() makes the resolver's input and
  // output types diverge, so RHF's transformed-values generic no longer lines
  // up with the form prop; the runtime values are correct, so the cast is safe.
  const typedForm = form as unknown as UseFormReturn<CreateIgCommentRequest>

  return (
    <Form {...form}>
      <IgCommentForm
        form={typedForm}
        isSubmitting={isPending}
        onCancel={() => router.push(`/space/${workspaceId}/ig-comments`)}
        onSubmit={handleSubmit}
        submitLabel={t("actions.save")}
        variant={variant}
      />
    </Form>
  )
}
