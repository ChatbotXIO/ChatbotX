"use client"

import Mention from "@tiptap/extension-mention"
import Placeholder from "@tiptap/extension-placeholder"
import { EditorContent, useEditor } from "@tiptap/react"
import emojiSuggestion from "./extensions/emoij/suggestion"
import { plainTextStarterKit } from "./extensions/plain-text-starter-kit"
import { TextFormatting } from "./extensions/text-formatting"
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
import { cn } from "@chatbotx.io/ui/lib/utils"
import EmojiPicker, { type EmojiClickData } from "emoji-picker-react"
import { CodeXml, Smile } from "lucide-react"
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import {
  TextFormatChannelNote,
  TextFormatToolbar,
  TOOLBAR_ICON_SIZE,
} from "./text-format-toolbar"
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
  /** The node's channel; picks the formatting note and which styles are muted. */
  channel?: string | null
  /** Opt in to the formatting toolbar, shortcuts, live styling and channel note. */
  textFormatting?: boolean
  /**
   * Rendered in the editor's toolbar, after the variable picker — the
   * character counter goes here so it sits with the emoji and custom field
   * controls rather than below the editor.
   */
  toolbarEnd?: ReactNode
}

interface EditorBarLayout {
  rootClassName: string | undefined
  toolbarEndClassName: string
  triggerClassName: string
  triggerIconProps: { className?: string; size: number; strokeWidth?: number }
}

/** The original bar: grey tab under the editor, white icons. */
const LEGACY_BAR_LAYOUT: EditorBarLayout = {
  rootClassName: undefined,
  triggerClassName: "p-2",
  triggerIconProps: { className: "text-white", size: 14 },
  toolbarEndClassName: "ps-1 pe-2",
}

/**
 * With formatting on, the bar floats right under the editor box like the
 * original one, so it takes no space and the card looks like a plain editor
 * until the editor is focused.
 */
const FORMATTING_BAR_LAYOUT: EditorBarLayout = {
  rootClassName:
    "min-w-0 max-w-full data-toolbar-visible:[&_.tiptap]:rounded-b-none",
  triggerClassName:
    "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-foreground/80 hover:bg-accent hover:text-foreground",
  triggerIconProps: { size: TOOLBAR_ICON_SIZE },
  toolbarEndClassName:
    "ms-auto shrink-0 whitespace-nowrap ps-1 pe-0.5 tabular-nums",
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
  channel,
  textFormatting = false,
}: TiptapEditorProps) => {
  const [isOpenEmoji, setIsOpenEmoji] = useState(false)
  const [isEditorFocused, setIsEditorFocused] = useState(false)
  const [isOpenCustomField, setIsOpenCustomField] = useState(false)
  const [isFormatMenuOpen, setIsFormatMenuOpen] = useState(false)
  const [isFormatBarFocused, setIsFormatBarFocused] = useState(false)
  // Tracks focus inside the format bar (React 19 ref cleanup removes the
  // listeners when the bar unmounts).
  const formatBarRef = useCallback((bar: HTMLDivElement | null) => {
    if (!bar) {
      return
    }
    const onFocusIn = () => setIsFormatBarFocused(true)
    const onFocusOut = (event: FocusEvent) => {
      if (!bar.contains(event.relatedTarget as Node | null)) {
        setIsFormatBarFocused(false)
      }
    }
    bar.addEventListener("focusin", onFocusIn)
    bar.addEventListener("focusout", onFocusOut)
    return () => {
      bar.removeEventListener("focusin", onFocusIn)
      bar.removeEventListener("focusout", onFocusOut)
      setIsFormatBarFocused(false)
    }
  }, [])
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
      ...(textFormatting ? [TextFormatting] : []),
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

  const isLocked = useReadOnlyWhenLocked(tiptapEditor)

  useEffect(() => {
    if (isLocked) {
      setIsOpenEmoji(false)
      setIsOpenCustomField(false)
    }
  }, [isLocked])

  useEffect(() => {
    if (tiptapEditor && initValue !== undefined) {
      // Empty content must clear to a single blank line, and loading content
      // is not an edit: emitting it would dirty the form on mount.
      tiptapEditor.commands.setContent(
        initValue
          ? plainTextToParagraphHtmlWithVariableMentions(
              initValue,
              promptVariableOptionsRef.current,
            )
          : "",
        { emitUpdate: false },
      )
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
      { emitUpdate: false },
    )
  }, [tiptapEditor, initValue, promptVariableOptions])

  const isFormatBarVisible =
    textFormatting && (isEditorFocused || isFormatMenuOpen)
  // The hidden bar still overlaps whatever sits under the editor (a step's
  // buttons, the add button), so it must let clicks through until it shows.
  // Focus inside the bar keeps it clickable: pressing a trigger that takes
  // focus blurs the editor first, and the click must still land.
  const isFormatBarInteractive = isFormatBarVisible || isFormatBarFocused
  const layout = textFormatting ? FORMATTING_BAR_LAYOUT : LEGACY_BAR_LAYOUT
  const { triggerClassName, triggerIconProps } = layout
  const controls = (
    <>
      {textFormatting ? (
        <TextFormatToolbar
          channel={channel}
          editor={tiptapEditor}
          isLocked={isLocked}
          onBusyChange={setIsFormatMenuOpen}
        />
      ) : null}
      {showEmojiPicker && (
        <Popover onOpenChange={setIsOpenEmoji} open={isOpenEmoji}>
          <PopoverTrigger
            nativeButton={false}
            onClick={() => setIsEditorFocused(true)}
            render={
              <div className={triggerClassName}>
                <Smile {...triggerIconProps} />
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
            <div className={triggerClassName}>
              <CodeXml {...triggerIconProps} />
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

      {toolbarEnd ? (
        <div className={layout.toolbarEndClassName}>{toolbarEnd}</div>
      ) : null}
    </>
  )
  const bar = textFormatting ? (
    <div
      className={cn(
        "absolute end-0 bottom-px z-10 flex w-max max-w-full translate-y-full flex-col items-stretch rounded-b-md border border-border bg-muted focus-within:opacity-100",
        isFormatBarVisible ? "opacity-100" : "opacity-0",
        !isFormatBarInteractive && "pointer-events-none",
      )}
      data-slot="text-format-bar"
      ref={formatBarRef}
    >
      <div className="flex w-full min-w-0 flex-nowrap items-center p-0.5">
        {controls}
      </div>
      <TextFormatChannelNote channel={channel} />
    </div>
  ) : (
    <div
      className={`${isEditorFocused ? "opacity-100" : "opacity-0"} absolute end-0 bottom-0 z-10 flex translate-y-full cursor-pointer items-center rounded-b-sm bg-gray-500 hover:bg-gray-600`}
    >
      {controls}
    </div>
  )

  return (
    <div
      className={cn("relative", layout.rootClassName)}
      data-toolbar-visible={isFormatBarVisible ? "" : undefined}
    >
      <EditorContent editor={tiptapEditor} />
      {bar}
    </div>
  )
}
