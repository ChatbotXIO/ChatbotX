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
import { updateFbCommentAction } from "../actions/update-fb-comment.action"
import {
  type CreateFbCommentRequest,
  createFbCommentRequest,
} from "../schema/action"
import type { FBCommentResource } from "../schema/resource"
import { FbCommentForm } from "./fb-comment-form"

export function EditFbCommentForm({
  workspaceId,
  initialData,
}: {
  workspaceId: string
  initialData: FBCommentResource
}) {
  const t = useTranslations()
  const router = useRouter()

  const form = useForm<CreateFbCommentRequest>({
    resolver: zodResolver(
      createFbCommentRequest.superRefine(
        refinePostHashtags(t("commentAutomation.postHashtags.required")),
      ),
    ) as Resolver<CreateFbCommentRequest>,
    mode: "onChange",
    defaultValues: {
      name: initialData.name,
      inboxId: initialData.inboxId,
      type: initialData.type as CreateFbCommentRequest["type"],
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
    updateFbCommentAction.bind(null, workspaceId, initialData.id),
    {
      onSuccess: () => {
        toast.success(
          t("messages.updatedSuccess", {
            feature: t("facebookCommentAutomation.title"),
          }),
        )
        // The saved values become the new baseline, so the form reads clean
        // again and actions that need a saved automation (Test on Messenger)
        // unlock without a page reload.
        form.reset(form.getValues())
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

  // The `.default()` on the platform field makes the resolver's input and output
  // types diverge, so RHF's transformed-values generic no longer lines up with
  // the form prop; the runtime values are correct, so the cast is safe.
  const typedForm = form as unknown as UseFormReturn<CreateFbCommentRequest>

  return (
    <Form {...form}>
      <FbCommentForm
        automationId={initialData.id}
        form={typedForm}
        isSubmitting={isPending}
        onCancel={() => router.push(`/space/${workspaceId}/fb-comments`)}
        onSubmit={handleSubmit}
        submitLabel={t("actions.save")}
      />
    </Form>
  )
}
