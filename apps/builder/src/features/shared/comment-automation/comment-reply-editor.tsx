"use client"

import type {
  ChannelType,
  CommentReplyType,
} from "@chatbotx.io/database/partials"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { RadioGroupField } from "@chatbotx.io/ui/components/form/radio-group-field"
import { useTranslations } from "next-intl"
import { useFormContext, useWatch } from "react-hook-form"
import { TiptapEditorField } from "@/components/tiptap/tiptap-editor-field"
import { useAIAgentSelectOptions } from "@/features/ai-agents/hooks/use-ai-agents"
import { useFlowSelectOptions } from "@/features/flows/provider/flow-hook"
import { useWorkspaceId } from "@/hooks/routing"
import { ReplyTextsField } from "./reply-texts-field"

const REPLY_TYPE_LABEL_KEYS = {
  text: "facebookCommentAutomation.replyType.text",
  flow: "facebookCommentAutomation.replyType.flow",
  AIAgent: "facebookCommentAutomation.replyType.AIAgent",
  none: "facebookCommentAutomation.replyType.none",
} as const satisfies Record<CommentReplyType, string>

type Props = {
  /** Form path of the reply object, e.g. `replyRules.0.publicReply`. */
  name: string
  label: string
  description?: string
  channel: ChannelType
  /** The reply kinds this channel can send on this branch, in display order. */
  types: readonly CommentReplyType[]
  /**
   * A public reply posts each text as its own comment reply, so it takes a
   * list; a private reply is a single message.
   */
  multiText: boolean
  /** Rendered next to the type choice, e.g. the Messenger test button. */
  action?: React.ReactNode
}

/**
 * One reply branch: what kind it is (text, flow, AI agent, none) and the
 * matching input. The same editor the default replies use, so a reply rule
 * offers exactly what the automation's own reply offers on that channel.
 */
export function CommentReplyEditor({
  name,
  label,
  description,
  channel,
  types,
  multiText,
  action,
}: Props) {
  const t = useTranslations()
  const { control } = useFormContext()
  const type = useWatch({ control, name: `${name}.type` }) as CommentReplyType
  const flowOptions = useFlowSelectOptions()
  const { options: aiAgentOptions } = useAIAgentSelectOptions(useWorkspaceId())

  const typeOptions = types.map((value) => ({
    label: t(REPLY_TYPE_LABEL_KEYS[value]),
    value,
  }))

  return (
    <div className="flex flex-col gap-2 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <RadioGroupField
          description={description}
          descriptionType="tooltip"
          label={label}
          name={`${name}.type`}
          options={typeOptions}
          orientation="horizontal"
          required
        />
        {action}
      </div>
      {type === "text" &&
        (multiText ? (
          <ReplyTextsField
            channel={channel}
            label={t("facebookCommentAutomation.replyMessage")}
            name={name}
            placeholder={t("facebookCommentAutomation.replyMessagePlaceholder")}
          />
        ) : (
          <TiptapEditorField
            channels={[channel]}
            includeBotFieldVariables
            label={t("facebookCommentAutomation.replyMessage")}
            name={`${name}.value`}
            placeholder={t("facebookCommentAutomation.replyMessagePlaceholder")}
            required
          />
        ))}
      {type === "flow" && (
        <ComboboxField
          emptyText={t("actions.noRecordFound")}
          label={t("fields.flow.label")}
          name={`${name}.value`}
          options={flowOptions}
          placeholder={t("actions.pleaseSelect")}
          required
        />
      )}
      {type === "AIAgent" && (
        <ComboboxField
          emptyText={t("actions.noRecordFound")}
          label={t("fields.aiAgent.label")}
          name={`${name}.value`}
          options={aiAgentOptions}
          placeholder={t("actions.pleaseSelect")}
          required
        />
      )}
    </div>
  )
}
