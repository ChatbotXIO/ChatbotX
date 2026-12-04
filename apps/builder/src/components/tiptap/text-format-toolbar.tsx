"use client"

import {
  previewTextFormatting,
  resolveChannelKey,
  resolveTextFormatting,
} from "@chatbotx.io/flow-config"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
} from "@chatbotx.io/ui/components/ui/popover"
import { Toggle } from "@chatbotx.io/ui/components/ui/toggle"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  INLINE_FORMAT_SYNTAX,
  LINE_FORMAT_SYNTAX,
  type TextFormatStyle,
  textFormatStyles,
} from "@chatbotx.io/utils/text-formatting"
import { type Editor, useEditorState } from "@tiptap/react"
import {
  Bold,
  CircleHelp,
  Code,
  Ellipsis,
  FileCode,
  Italic,
  List,
  ListOrdered,
  type LucideIcon,
  Quote,
  Strikethrough,
} from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import {
  Fragment,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react"
import { INBOX_ICON_CONFIG } from "@/features/inboxes/components/inbox-icon"
import {
  applyTextFormat,
  getActiveTextFormatStyles,
  isInlineFormatStyle,
  TEXT_FORMAT_SHORTCUTS,
} from "./extensions/text-formatting"

/** Toolbar icons, at the size the rest of the composer uses. */
export const TOOLBAR_ICON_SIZE = 16

/** Every style's label; the toolbar, guide and channel note read it. */
const TEXT_FORMAT_STYLE_MESSAGE_KEYS = {
  bold: "textFormatting.styles.bold",
  italic: "textFormatting.styles.italic",
  strikethrough: "textFormatting.styles.strikethrough",
  inlineCode: "textFormatting.styles.inlineCode",
  monospace: "textFormatting.styles.monospace",
  quote: "textFormatting.styles.quote",
  bulletList: "textFormatting.styles.bulletList",
  numberedList: "textFormatting.styles.numberedList",
} as const satisfies Record<TextFormatStyle, string>

const STYLE_ICONS: Record<TextFormatStyle, LucideIcon> = {
  bold: Bold,
  italic: Italic,
  strikethrough: Strikethrough,
  inlineCode: Code,
  monospace: FileCode,
  quote: Quote,
  bulletList: List,
  numberedList: ListOrdered,
}

const BUTTON_STYLES = [
  "bold",
  "italic",
  "strikethrough",
  "inlineCode",
] as const satisfies readonly TextFormatStyle[]

const MENU_STYLES = [
  "monospace",
  "quote",
  "bulletList",
  "numberedList",
] as const satisfies readonly TextFormatStyle[]

const MAC_PLATFORM = /Mac|iPhone|iPad/
const SHORTCUT_MODIFIERS: Record<string, { mac: string; other: string }> = {
  Mod: { mac: "⌘", other: "Ctrl+" },
  Shift: { mac: "⇧", other: "Shift+" },
}

const formatShortcut = (shortcut: string): string => {
  const isMac = MAC_PLATFORM.test(navigator.platform)
  const keys = shortcut.split("-")
  const key = (keys.pop() ?? "").toUpperCase()
  const modifiers = keys.map((name) => {
    const modifier = SHORTCUT_MODIFIERS[name]
    return (isMac ? modifier?.mac : modifier?.other) ?? ""
  })
  return `${modifiers.join("")}${key}`
}

/** What authors type for a style, built from the syntax tables. */
const syntaxExample = (style: TextFormatStyle, sample: string): string => {
  if (isInlineFormatStyle(style)) {
    const { marker } = INLINE_FORMAT_SYNTAX[style]
    return `${marker}${sample}${marker}`
  }
  return `${LINE_FORMAT_SYNTAX[style].prefixAt(0)}${sample}`
}

const useChannelTextFormatting = (channel: string | null | undefined) => {
  const t = useTranslations()
  return {
    formatting: resolveTextFormatting(channel),
    renderedStyles: previewTextFormatting(channel).styles,
    channelLabel: t(
      INBOX_ICON_CONFIG[resolveChannelKey(channel)].defaultLabelKey,
    ),
  }
}

type TextFormatToolbarProps = {
  channel: string | null | undefined
  editor: Editor | null
  isLocked: boolean
  /** True while the overflow menu or guide is open, so the bar stays visible. */
  onBusyChange: (isBusy: boolean) => void
}

export const TextFormatToolbar = ({
  channel,
  editor,
  isLocked,
  onBusyChange,
}: TextFormatToolbarProps) => {
  const t = useTranslations()
  const { renderedStyles, channelLabel } = useChannelTextFormatting(channel)
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [isGuideOpen, setIsGuideOpen] = useState(false)
  const menuTriggerRef = useRef<HTMLButtonElement>(null)
  // The guide opens once the menu has finished closing, and the menu then
  // leaves focus alone: handing it to the editor would take it from the guide,
  // and Escape only reaches the guide while focus is inside it.
  const isGuideRequested = useRef(false)

  const activeStyles =
    useEditorState({
      editor,
      selector: ({ editor: current }) =>
        current ? getActiveTextFormatStyles(current) : [],
      equalityFn: (previous, next) => previous?.join() === next?.join(),
    }) ?? []

  useEffect(() => {
    if (isLocked) {
      setIsMenuOpen(false)
      setIsGuideOpen(false)
    }
  }, [isLocked])

  useEffect(() => {
    onBusyChange(isMenuOpen || isGuideOpen)
  }, [isMenuOpen, isGuideOpen, onBusyChange])

  // The guide and menu sit inside a sheet that also closes on Escape; stopping
  // the key here closes only the one that is open.
  const closeOnEscape =
    (close: () => void) => (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== "Escape") {
        return
      }
      event.stopPropagation()
      close()
      editor?.view.focus()
    }

  const apply = (style: TextFormatStyle) => {
    if (editor) {
      editor.view.focus()
      applyTextFormat(editor, style)
    }
  }

  const formattingNotShown = (style: TextFormatStyle) =>
    renderedStyles.includes(style)
      ? undefined
      : t("textFormatting.formattingNotShown", { channel: channelLabel })

  return (
    <div
      aria-label={t("textFormatting.toolbarLabel")}
      className="flex shrink-0 flex-nowrap items-center"
      role="toolbar"
    >
      {BUTTON_STYLES.map((style) => {
        const Icon = STYLE_ICONS[style]
        const label = t(TEXT_FORMAT_STYLE_MESSAGE_KEYS[style])
        const shortcut = TEXT_FORMAT_SHORTCUTS[style]
        const typedNote = formattingNotShown(style)
        return (
          <Tooltip key={style}>
            <TooltipTrigger
              render={
                <Toggle
                  aria-label={label}
                  className={cn(
                    "size-6 min-w-6 p-0 text-foreground/80 hover:bg-accent hover:text-foreground data-pressed:bg-accent data-pressed:text-foreground",
                    typedNote && "opacity-40",
                  )}
                  disabled={isLocked}
                  onMouseDown={(event) => event.preventDefault()}
                  onPressedChange={() => apply(style)}
                  pressed={activeStyles.includes(style)}
                  size="sm"
                />
              }
            >
              <Icon size={TOOLBAR_ICON_SIZE} />
            </TooltipTrigger>
            <TooltipContent>
              <div className="flex flex-col">
                <span>
                  {shortcut ? `${label} (${formatShortcut(shortcut)})` : label}
                </span>
                {typedNote ? (
                  <span className="opacity-80">{typedNote}</span>
                ) : null}
              </div>
            </TooltipContent>
          </Tooltip>
        )
      })}

      <DropdownMenu
        onOpenChange={(isOpen) => {
          // Cleared on open, not when the guide shows: the menu reads it while
          // closing, after its close animation completes.
          if (isOpen) {
            isGuideRequested.current = false
          }
          setIsMenuOpen(isOpen)
        }}
        onOpenChangeComplete={(isOpen) => {
          if (!isOpen && isGuideRequested.current) {
            setIsGuideOpen(true)
          }
        }}
        open={isMenuOpen}
      >
        <DropdownMenuTrigger
          aria-label={t("textFormatting.moreStyles")}
          className="inline-flex size-6 items-center justify-center rounded-md text-foreground/80 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
          disabled={isLocked}
          ref={menuTriggerRef}
        >
          <Ellipsis size={TOOLBAR_ICON_SIZE} />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-52"
          finalFocus={() =>
            isGuideRequested.current ? false : (editor?.view.dom ?? null)
          }
          onKeyDown={closeOnEscape(() => setIsMenuOpen(false))}
        >
          {MENU_STYLES.map((style) => {
            const Icon = STYLE_ICONS[style]
            const typedNote = formattingNotShown(style)
            return (
              <DropdownMenuCheckboxItem
                checked={activeStyles.includes(style)}
                className={cn(typedNote && "text-muted-foreground")}
                closeOnClick
                key={style}
                onCheckedChange={() => apply(style)}
                title={typedNote}
              >
                <Icon />
                {t(TEXT_FORMAT_STYLE_MESSAGE_KEYS[style])}
              </DropdownMenuCheckboxItem>
            )
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              isGuideRequested.current = true
            }}
          >
            <CircleHelp />
            {t("textFormatting.guide.title")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Popover onOpenChange={setIsGuideOpen} open={isGuideOpen}>
        <PopoverContent
          align="end"
          anchor={menuTriggerRef}
          className="w-64"
          finalFocus={() => editor?.view.dom ?? null}
          onKeyDown={closeOnEscape(() => setIsGuideOpen(false))}
          // Escape only reaches the guide while focus is inside it.
          ref={(popup) => popup?.focus()}
          tabIndex={-1}
        >
          <PopoverHeader>
            <PopoverTitle>{t("textFormatting.guide.title")}</PopoverTitle>
            <PopoverDescription>
              {t("textFormatting.guide.description")}
            </PopoverDescription>
          </PopoverHeader>
          <dl className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1.5 text-xs">
            {textFormatStyles.options.map((style) => (
              <Fragment key={style}>
                <dt>{t(TEXT_FORMAT_STYLE_MESSAGE_KEYS[style])}</dt>
                <dd>
                  <code className="rounded bg-muted px-1 py-0.5 font-mono">
                    {syntaxExample(style, t("textFormatting.guide.sample"))}
                  </code>
                </dd>
              </Fragment>
            ))}
          </dl>
        </PopoverContent>
      </Popover>
      <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
    </div>
  )
}

type TextFormatChannelNoteProps = {
  channel: string | null | undefined
}

/**
 * Tells the author, for a single channel, where the symbols show as typed or
 * only some styles render. A channel that renders everything, or a node on
 * several channels, gets no note.
 */
export const TextFormatChannelNote = ({
  channel,
}: TextFormatChannelNoteProps) => {
  const t = useTranslations()
  const format = useFormatter()
  const { formatting, channelLabel } = useChannelTextFormatting(channel)

  const note = (() => {
    if (formatting.kind === "mixed") {
      return null
    }
    const { support } = formatting
    if (!support) {
      return t("textFormatting.notes.none", { channel: channelLabel })
    }
    if (support.styles.length === textFormatStyles.options.length) {
      return null
    }
    return t("textFormatting.notes.some", {
      channel: channelLabel,
      styles: format.list(
        support.styles.map((style) => t(TEXT_FORMAT_STYLE_MESSAGE_KEYS[style])),
      ),
    })
  })()

  return note ? (
    <p
      className="truncate border-border border-t px-1.5 py-0.5 text-[11px] text-muted-foreground leading-4"
      data-slot="text-format-note"
    >
      {note}
    </p>
  ) : null
}
