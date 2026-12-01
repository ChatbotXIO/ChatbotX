"use client"

import Mention from "@tiptap/extension-mention"
import Placeholder from "@tiptap/extension-placeholder"
import { EditorContent, useEditor } from "@tiptap/react"
import emojiSuggestion from "./extensions/emoij/suggestion"
import { plainTextStarterKit } from "./extensions/plain-text-starter-kit"
import {
  plainTextToParagraphHtmlWithVariableMentions,
  renderVariableMentionHTML,
  renderVariableMentionText,
  toVariableMentionAttrs,
} from "./extensions/variable-injection/mention"
import variableInjectionSuggestion from "./extensions/variable-injection/suggestion"
import { configureFlowEditorEmoji } from "./fully-qualified-github-emojis"
import { htmlToPlainTextWithBlocks } from "./html-to-plain-text"
import "./tiptap-editor.css"
import type { ChannelType } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import EmojiPicker, { type EmojiClickData } from "emoji-picker-react"
import { CodeXml, Smile } from "lucide-react"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { usePromptVariableOptions } from "./use-prompt-variable-options"
import { useReadOnlyWhenLocked } from "./use-read-only-when-locked"

type TiptapEditorProps = {
  initValue?: string
  placeholder?: string
  showEmojiPicker?: boolean
  enableEmoji?: boolean
  channels?: ChannelType[]
  includeCouponVariables?: boolean
  includePipelineVariables?: boolean
  /** Adds the `{{post.*}}` / `{{comment.*}}` group of a post-comment trigger run. */
  includePostCommentVariables?: boolean
  includeRawCustomFieldVariables?: boolean
  includeBotFieldVariables?: boolean
  onChange?: (content: string) => void
  /**
   * Rendered in the editor's toolbar, after the variable picker — the
   * character counter goes here so it sits with the emoji and custom field
   * controls rather than below the editor.
   */
  toolbarEnd?: ReactNode
}

export const TiptapEditor = ({
  initValue,
  onChange,
  channels,
  includeCouponVariables = false,
  includePipelineVariables = false,
  includePostCommentVariables = false,
  includeRawCustomFieldVariables = false,
  includeBotFieldVariables = false,
  placeholder = "Type a message...",
  showEmojiPicker = true,
  enableEmoji = true,
  toolbarEnd,
}: TiptapEditorProps) => {
  const [isOpenEmoji, setIsOpenEmoji] = useState(false)
  const [isEditorFocused, setIsEditorFocused] = useState(false)
  const [isOpenCustomField, setIsOpenCustomField] = useState(false)
  const promptVariableOptions = usePromptVariableOptions({
    channels,
    includeCouponVariables,
    includePipelineVariables,
    includePostCommentVariables,
    includeRawCustomFieldVariables,
    includeBotFieldVariables,
  })
  const promptVariableOptionsRef = useRef(promptVariableOptions)

  useEffect(() => {
    promptVariableOptionsRef.current = promptVariableOptions
  }, [promptVariableOptions])

  const tiptapEditor = useEditor({
    extensions: [
      // Saved as plain text: channel syntax such as WhatsApp `*bold*` must
      // survive verbatim, not become a mark that `getText()` drops.
      plainTextStarterKit,
      Mention.configure({
        renderHTML: renderVariableMentionHTML,
        renderText: renderVariableMentionText,
        suggestion: variableInjectionSuggestion({
          listOfPromptVariables: () => promptVariableOptionsRef.current,
        }),
      }),
      ...(enableEmoji ? [configureFlowEditorEmoji(emojiSuggestion)] : []),
      Placeholder.configure({
        placeholder,
      }),
    ],
    parseOptions: {
      preserveWhitespace: "full",
    },
    editorProps: {
      transformPastedText(text) {
        return text.replace(/\xA0/g, " ")
      },
      transformPastedHTML(html) {
        return plainTextToParagraphHtmlWithVariableMentions(
          htmlToPlainTextWithBlocks(html),
          promptVariableOptionsRef.current,
        )
      },
    },
    // Don't render immediately on the server to avoid SSR issues
    immediatelyRender: false,
    onUpdate: ({ editor }) => {
      const text = editor.getText({ blockSeparator: "\n" })
      onChange?.(text)
    },
    onFocus: () => {
      setIsEditorFocused(true)
    },
    onBlur: () => {
      setIsEditorFocused(false)
    },
  })

  const onEmojiClick = (emojiObject: EmojiClickData) => {
    setEditorValue(emojiObject.emoji)
  }

  const setEditorValue = (value: string) => {
    if (tiptapEditor) {
      tiptapEditor.commands.insertContent(value)
      tiptapEditor.commands.focus()
    }
  }

  useReadOnlyWhenLocked(tiptapEditor)

  useEffect(() => {
    if (tiptapEditor && initValue) {
      const html = plainTextToParagraphHtmlWithVariableMentions(
        initValue,
        promptVariableOptionsRef.current,
      )
      tiptapEditor.commands.setContent(html)
    }
  }, [tiptapEditor, initValue])

  // Variable options load lazily (custom/bot fields, coupons), so the initial
  // hydration above may have escaped known tokens as plain text. Once options
  // arrive, upgrade them to labeled mention chips — but only while the
  // document still equals `initValue` and the editor is not focused, so a
  // user's in-progress edit is never clobbered.
  useEffect(() => {
    if (!(tiptapEditor && initValue) || tiptapEditor.isFocused) {
      return
    }
    if (tiptapEditor.getText({ blockSeparator: "\n" }) !== initValue) {
      return
    }
    tiptapEditor.commands.setContent(
      plainTextToParagraphHtmlWithVariableMentions(
        initValue,
        promptVariableOptions,
      ),
    )
  }, [tiptapEditor, initValue, promptVariableOptions])

  return (
    <div className="relative">
      <EditorContent
        // className="min-h-[calc(3*1.5em+0.5rem)]"
        editor={tiptapEditor}
      />

      <div
        className={`${isEditorFocused ? "opacity-100" : "opacity-0"} absolute end-0 bottom-0 z-10 flex translate-y-full cursor-pointer items-center rounded-b-sm bg-gray-500 hover:bg-gray-600`}
      >
        {showEmojiPicker && (
          <Popover onOpenChange={setIsOpenEmoji} open={isOpenEmoji}>
            <PopoverTrigger
              nativeButton={false}
              onClick={() => setIsEditorFocused(true)}
              render={
                <div className="p-2">
                  <Smile className="text-white" size={14} />
                </div>
              }
            />
            <PopoverContent className="w-auto p-0">
              <EmojiPicker onEmojiClick={onEmojiClick} />
            </PopoverContent>
          </Popover>
        )}

        <Popover onOpenChange={setIsOpenCustomField} open={isOpenCustomField}>
          <PopoverTrigger
            nativeButton={false}
            onClick={() => setIsEditorFocused(true)}
            render={
              <div className="p-2">
                <CodeXml className="text-white" size={14} />
              </div>
            }
          />
          <PopoverContent className="w-auto p-0">
            {promptVariableOptions.length > 0 && (
              <div className="max-h-60 w-50 overflow-y-auto">
                {promptVariableOptions.map((field, index) => {
                  const showGroup =
                    Boolean(field.group) &&
                    promptVariableOptions[index - 1]?.group !== field.group

                  return (
                    <div key={field.value}>
                      {showGroup ? (
                        <div className="px-2 pt-2 pb-1 font-medium text-muted-foreground text-xs">
                          {field.group}
                        </div>
                      ) : null}
                      <Button
                        className="w-full cursor-pointer justify-start rounded-none p-2"
                        onClick={() => {
                          tiptapEditor
                            ?.chain()
                            .insertContent({
                              type: "mention",
                              attrs: toVariableMentionAttrs(field),
                            })
                            .focus()
                            .run()
                          setIsOpenCustomField(false)
                        }}
                        variant="ghost"
                      >
                        {field.label}
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
          </PopoverContent>
        </Popover>

        {toolbarEnd ? <div className="ps-1 pe-2">{toolbarEnd}</div> : null}
      </div>
    </div>
  )
}
