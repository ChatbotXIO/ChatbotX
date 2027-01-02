"use client"

import type {
  ChannelType,
  InboxProviderAiState,
} from "@chatbotx.io/database/partials"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@chatbotx.io/ui/components/ui/dropdown-menu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import {
  AtSignIcon,
  BotIcon,
  BotOffIcon,
  CircleCheckIcon,
  ClipboardCheckIcon,
  ClockAlertIcon,
  ClockIcon,
  EyeOffIcon,
  HeadsetIcon,
  ListChecksIcon,
  ListTodoIcon,
  type LucideIcon,
  MailOpenIcon,
  MailXIcon,
  MessageCircleIcon,
  MessageSquareDashedIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  PhoneIcon,
  PhoneOffIcon,
  StarIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  VideoIcon,
  VideoOffIcon,
} from "lucide-react"
import { useTranslations } from "next-intl"
import { type FocusEvent, useRef, useState } from "react"
import { NeedsAttentionChip } from "@/features/conversation-intelligence/components/needs-attention-chip"
import {
  COMMENT_OPTION_FILTERS,
  type CommentOption,
  commentOptionOf,
  hasInboxUrlFilters,
  type InboxUrlFilters,
} from "../../lib/conversation-filter-url"
import { withKind } from "../../lib/source-filters"
import { hasProviderAiChannelConflict } from "../../schema/query"
import { DateFilter } from "./date-filter"
import { SourceFilter } from "./source-filter"
import { TagFilter } from "./tag-filter"
import {
  TOOLBAR_MENU_CLASS,
  ToolbarButton,
  ToolbarRadioMark,
} from "./toolbar-button"
import { scrollerStyle, useScrollEdges } from "./use-scroll-edges"

/** Delay before a submenu opens on hover, so passing over the toolbar opens nothing. */
const HOVER_OPEN_DELAY_MS = 120

type MessageKey = Parameters<ReturnType<typeof useTranslations>>[0]

type ReplyChoice = "newest" | "longest" | "readNoReply"

type ToolbarOption = {
  value: string
  labelKey: MessageKey
  /** Shown on the item while this option is the one in effect. */
  icon: LucideIcon
  /** The filters after this option is picked. */
  apply: (filters: InboxUrlFilters) => InboxUrlFilters
  /** True when the funnel's channel cannot answer this option: it is shown but cannot be picked. */
  isDisabled?: (channel: ChannelType | undefined) => boolean
}

type ToolbarItem = {
  id: string
  /** Shown while no option is selected. */
  icon: LucideIcon
  labelKey: MessageKey
  /** Shown only to a member who may see email addresses and phone numbers (the list ignores these filters for the others). */
  needsContactInfoAccess?: true
  isActive: (filters: InboxUrlFilters) => boolean
  /** A click on a plain item, or a mouse click on a menu item's icon; also how picking the option that is on turns a menu item off. */
  toggle: (filters: InboxUrlFilters) => InboxUrlFilters
  /** While the item is off, a mouse click on the icon only opens the menu: for an item whose default option filters nothing, so applying it would look like a dead click. While it is on, the click still turns it off (back to the default). */
  iconOpensMenuOnly?: true
  /** Present when the item has options: it then opens a submenu. */
  menu?: {
    /** The option that is on, or `null` while the item is off. */
    selected: (filters: InboxUrlFilters) => string | null
    /** The option a click on the icon applies: the menu shows it as selected while the item is off. */
    defaultValue: string
    options: readonly ToolbarOption[]
  }
}

const REPLY_CHOICES: readonly {
  value: ReplyChoice
  labelKey: MessageKey
  icon: LucideIcon
  filters: Pick<InboxUrlFilters, "replyState" | "order">
}[] = [
  {
    value: "newest",
    labelKey: "inboxFilters.rail.unrepliedNewest",
    icon: ClockIcon,
    filters: { replyState: "unreplied", order: undefined },
  },
  {
    value: "longest",
    labelKey: "inboxFilters.rail.unrepliedLongest",
    icon: ClockAlertIcon,
    filters: { replyState: "unreplied", order: "waitingLongest" },
  },
  {
    value: "readNoReply",
    labelKey: "inboxFilters.rail.unrepliedReadNoReply",
    icon: MailOpenIcon,
    filters: { replyState: "readNoReply", order: undefined },
  },
]

const replyChoiceOf = (filters: InboxUrlFilters): ReplyChoice | null => {
  if (filters.replyState === "readNoReply") {
    return "readNoReply"
  }
  if (filters.replyState === "unreplied") {
    return filters.order === "waitingLongest" ? "longest" : "newest"
  }
  return null
}

const ALL_OPTION = "all"

const COMMENT_OPTION_ICONS: Record<CommentOption, LucideIcon> = {
  notSent: MessageSquareDashedIcon,
  orderMarked: ClipboardCheckIcon,
  live: VideoIcon,
  notLive: VideoOffIcon,
}

const COMMENT_OPTION_LABELS: Record<CommentOption, MessageKey> = {
  notSent: "inboxFilters.rail.commentsNotPrivatelyMessaged",
  orderMarked: "inboxFilters.rail.commentsOrderMarked",
  live: "inboxFilters.rail.commentsLive",
  notLive: "inboxFilters.rail.commentsNotLive",
}

/** Comments: a toggle on the icon, with a submenu of options (the first is plain "All"). */
const COMMENTS_ITEM: ToolbarItem = {
  id: "comment",
  // The same icon as a comment row of the list.
  icon: MessageSquareTextIcon,
  labelKey: "inboxFilters.rail.comments",
  isActive: (filters) => filters.kind === "comment",
  toggle: (filters) =>
    withKind(filters, filters.kind === "comment" ? undefined : "comment"),
  menu: {
    selected: (filters) =>
      filters.kind === "comment"
        ? (commentOptionOf(filters) ?? ALL_OPTION)
        : null,
    defaultValue: ALL_OPTION,
    options: [
      {
        value: ALL_OPTION,
        labelKey: "inboxFilters.rail.optionAll",
        icon: MessageSquareTextIcon,
        apply: (filters) => withKind(filters, "comment"),
      },
      ...(Object.keys(COMMENT_OPTION_FILTERS) as CommentOption[]).map(
        (option) => ({
          value: option,
          labelKey: COMMENT_OPTION_LABELS[option],
          icon: COMMENT_OPTION_ICONS[option],
          apply: (filters: InboxUrlFilters) => ({
            ...withKind(filters, "comment"),
            ...COMMENT_OPTION_FILTERS[option],
          }),
        }),
      ),
    ],
  },
}

const PROVIDER_AI_OPTIONS: readonly {
  value: InboxProviderAiState
  labelKey: MessageKey
  icon: LucideIcon
}[] = [
  {
    value: "handling",
    labelKey: "inboxFilters.rail.aiHandling",
    icon: BotIcon,
  },
  {
    value: "turnedOff",
    labelKey: "inboxFilters.rail.aiTurnedOff",
    icon: BotOffIcon,
  },
  {
    value: "handedOver",
    labelKey: "inboxFilters.rail.aiHandedOver",
    icon: HeadsetIcon,
  },
]

/**
 * Messages: a toggle on the icon, with a submenu of the channel provider's
 * business AI (`providerAiState`; the first is plain "All"). It is independent
 * of the header's Handled by menu (the local bot), so the two combine.
 * `withKind` also clears the `aiState` an old link may carry: it has no control.
 */
const MESSAGES_ITEM: ToolbarItem = {
  id: "direct",
  // The same icon as a message (direct) row of the list.
  icon: MessageCircleIcon,
  labelKey: "inboxFilters.rail.messages",
  isActive: (filters) => filters.kind === "direct",
  toggle: (filters) =>
    withKind(filters, filters.kind === "direct" ? undefined : "direct"),
  menu: {
    selected: (filters) =>
      filters.kind === "direct"
        ? (filters.providerAiState ?? ALL_OPTION)
        : null,
    defaultValue: ALL_OPTION,
    options: [
      {
        value: ALL_OPTION,
        labelKey: "inboxFilters.rail.optionAll",
        icon: MessageCircleIcon,
        apply: (filters) => ({
          ...withKind(filters, "direct"),
          providerAiState: undefined,
        }),
      },
      ...PROVIDER_AI_OPTIONS.map((option) => ({
        ...option,
        // The list refuses these pairs (same rule table): never offered.
        isDisabled: (channel: ChannelType | undefined) =>
          hasProviderAiChannelConflict({
            providerAiState: option.value,
            channel,
          }),
        apply: (filters: InboxUrlFilters) => ({
          ...withKind(filters, "direct"),
          providerAiState: option.value,
        }),
      })),
    ],
  },
}

/** Reviews: a toggle on the icon, with a submenu of the recommendation (the first is plain "All"). */
const REVIEWS_ITEM: ToolbarItem = {
  id: "review",
  icon: StarIcon,
  labelKey: "inboxFilters.rail.reviews",
  isActive: (filters) => filters.kind === "review",
  toggle: (filters) =>
    withKind(filters, filters.kind === "review" ? undefined : "review"),
  menu: {
    selected: (filters) =>
      filters.kind === "review" ? (filters.recommendation ?? ALL_OPTION) : null,
    defaultValue: ALL_OPTION,
    options: [
      {
        value: ALL_OPTION,
        labelKey: "inboxFilters.rail.optionAll",
        icon: StarIcon,
        // `withKind` keeps the recommendation of a review list; "All" drops it.
        apply: (filters) => ({
          ...withKind(filters, "review"),
          recommendation: undefined,
        }),
      },
      {
        value: "positive",
        labelKey: "inboxFilters.rail.reviewsRecommends",
        icon: ThumbsUpIcon,
        apply: (filters) => ({
          ...withKind(filters, "review"),
          recommendation: "positive",
        }),
      },
      {
        value: "negative",
        labelKey: "inboxFilters.rail.reviewsDoesNotRecommend",
        icon: ThumbsDownIcon,
        apply: (filters) => ({
          ...withKind(filters, "review"),
          recommendation: "negative",
        }),
      },
    ],
  },
}

const HAS = "has"
const HAS_NOT = "hasNot"

/**
 * Phone and Email: one menu each over a boolean filter (`hasPhone`, `hasEmail`).
 * The first option is the default: a click on the icon applies it, and the menu
 * shows it as selected while the filter is off.
 */
const contactDetailItem = ({
  id,
  icon,
  noIcon,
  labelKey,
  field,
  hasLabelKey,
  noLabelKey,
}: {
  id: string
  /** Shown while the item is off or on "has". */
  icon: LucideIcon
  /** Shown while the item is on "no". */
  noIcon: LucideIcon
  labelKey: MessageKey
  field: "hasPhone" | "hasEmail"
  hasLabelKey: MessageKey
  noLabelKey: MessageKey
}): ToolbarItem => ({
  id,
  icon,
  labelKey,
  needsContactInfoAccess: true,
  isActive: (filters) => filters[field] !== undefined,
  toggle: (filters) => ({
    ...filters,
    [field]: filters[field] === undefined ? true : undefined,
  }),
  menu: {
    selected: (filters) => {
      const value = filters[field]
      if (value === undefined) {
        return null
      }
      return value ? HAS : HAS_NOT
    },
    defaultValue: HAS,
    options: [
      {
        value: HAS,
        labelKey: hasLabelKey,
        icon,
        apply: (filters) => ({ ...filters, [field]: true }),
      },
      {
        value: HAS_NOT,
        labelKey: noLabelKey,
        icon: noIcon,
        apply: (filters) => ({ ...filters, [field]: false }),
      },
    ],
  },
})

/**
 * The quick filters between All and Date, in toolbar order. An item with
 * a `menu` opens a submenu of options (one on at a time); one without is a
 * plain toggle.
 */
const TOOLBAR_ITEMS: readonly ToolbarItem[] = [
  {
    id: "unread",
    icon: EyeOffIcon,
    labelKey: "inboxFilters.rail.unread",
    isActive: (filters) => filters.unread === true,
    toggle: (filters) => ({
      ...filters,
      unread: filters.unread ? undefined : true,
    }),
  },
  COMMENTS_ITEM,
  MESSAGES_ITEM,
  REVIEWS_ITEM,
  contactDetailItem({
    id: "phone",
    icon: PhoneIcon,
    noIcon: PhoneOffIcon,
    labelKey: "inboxFilters.rail.phone",
    field: "hasPhone",
    hasLabelKey: "inboxFilters.rail.hasPhone",
    noLabelKey: "inboxFilters.rail.noPhone",
  }),
  contactDetailItem({
    id: "email",
    icon: AtSignIcon,
    noIcon: MailXIcon,
    labelKey: "inboxFilters.rail.email",
    field: "hasEmail",
    hasLabelKey: "inboxFilters.rail.hasEmail",
    noLabelKey: "inboxFilters.rail.noEmail",
  }),
  {
    id: "unreplied",
    icon: ClockIcon,
    labelKey: "inboxFilters.rail.unreplied",
    isActive: (filters) => replyChoiceOf(filters) !== null,
    toggle: (filters) =>
      replyChoiceOf(filters) === null
        ? { ...filters, replyState: "unreplied" }
        : { ...filters, replyState: undefined, order: undefined },
    menu: {
      selected: replyChoiceOf,
      defaultValue: REPLY_CHOICES[0].value,
      options: REPLY_CHOICES.map((choice) => ({
        value: choice.value,
        labelKey: choice.labelKey,
        icon: choice.icon,
        apply: (filters) => ({ ...filters, ...choice.filters }),
      })),
    },
  },
]

type TaskChoice = "all" | "open" | "closed"

/** Tasks: a completed (archived) conversation is a closed task; a new customer message reopens it. */
const TASK_CHOICES: readonly {
  value: TaskChoice
  labelKey: MessageKey
  icon: LucideIcon
  resolution: InboxUrlFilters["resolution"]
}[] = [
  {
    value: "all",
    labelKey: "inboxFilters.rail.optionAll",
    icon: ListChecksIcon,
    resolution: undefined,
  },
  {
    value: "open",
    labelKey: "inboxFilters.tasks.open",
    icon: ListTodoIcon,
    resolution: "open",
  },
  {
    value: "closed",
    labelKey: "inboxFilters.tasks.closed",
    icon: CircleCheckIcon,
    resolution: "closed",
  },
]

/**
 * All is the default, so it is the one choice that is on while
 * the item is not lit, and it filters nothing. While it is unlit a click on the
 * icon only opens the menu; Open or Closed light the item, a click on the lit
 * icon goes back to All, and so does picking the one
 * that is on goes back to All.
 */
const TASKS_ITEM: ToolbarItem = {
  id: "tasks",
  icon: ListChecksIcon,
  labelKey: "inboxFilters.tasks.label",
  isActive: (filters) => filters.resolution !== undefined,
  toggle: (filters) => ({ ...filters, resolution: undefined }),
  iconOpensMenuOnly: true,
  menu: {
    selected: (filters) => filters.resolution ?? "all",
    defaultValue: "all",
    options: TASK_CHOICES.map((choice) => ({
      value: choice.value,
      labelKey: choice.labelKey,
      icon: choice.icon,
      apply: (filters) => ({ ...filters, resolution: choice.resolution }),
    })),
  },
}

type ToolbarMenuItemProps = {
  icon: LucideIcon
  isActive: boolean
  /** The accessible name and tooltip: the item's name, with the selected option while one is. */
  label: string
  /** The menu's first line: the item's name. */
  heading: string
  /** The option shown as selected: the one that is on, or the default while the item is off. */
  value: string
  options: readonly { value: string; label: string; isDisabled: boolean }[]
  /** Absent: a mouse click on the icon only opens the menu. */
  onToggle?: () => void
  onPick: (value: string) => void
}

/**
 * A toolbar item with a submenu. The submenu opens on hover, click, tap and
 * keyboard (Base UI's menu handles focus, arrow keys, Escape and ARIA). Only a
 * mouse click on the icon also toggles the filter: a tap or a
 * key press just opens the menu, and the filter then changes through a menu
 * option (a tap that also toggled could not reach "Waiting longest" without
 * turning Unreplied on first). Every option has a radio mark in front, and
 * while the item is off the menu already shows its default option as selected:
 * what a click on the icon would apply. A click on any option applies it, the
 * default one included (the click is read on the option, because a radio group
 * does not report the value that is already selected). While the item is on,
 * a click on the option that is on turns the filter off, so a tap or a key
 * press can clear it without "All". Picking an option closes the menu and
 * leaves focus on the icon, unless focus already moved to another control. The hover layer is the menu
 * itself, whose first line is the item's name (one floating layer), so a pointer never opens the name tooltip (the controlled tooltip
 * cancels its `trigger-hover` opening). Keyboard focus still shows the name
 * (with the selected option), like the plain items, and an open menu hides it. The menu is
 * not modal: no backdrop and no scroll lock, so a click on a neighbouring icon
 * acts at once and closes the menu.
 */
function ToolbarMenuItem({
  heading,
  icon: Icon,
  isActive,
  label,
  onPick,
  onToggle,
  options,
  value,
}: ToolbarMenuItemProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [isTipOpen, setIsTipOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  // The pointer of the press in progress; a keyboard click has none.
  const pressedWith = useRef<string | null>(null)
  return (
    <DropdownMenu modal={false} onOpenChange={setIsOpen} open={isOpen}>
      <Tooltip
        // Keyboard focus only: a pointer never opens it (the menu is the one hover layer), and the open menu hides it.
        onOpenChange={(open, details) => {
          if (open && details.reason === "trigger-hover") {
            details.cancel()
            return
          }
          setIsTipOpen(open)
        }}
        open={isTipOpen && !isOpen}
      >
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              delay={HOVER_OPEN_DELAY_MS}
              openOnHover
              render={
                <ToolbarButton
                  aria-label={label}
                  aria-pressed={isActive}
                  isActive={isActive}
                  onClick={() => {
                    const isMouse = pressedWith.current === "mouse"
                    pressedWith.current = null
                    if (isMouse) {
                      onToggle?.()
                    }
                  }}
                  onPointerCancel={() => {
                    pressedWith.current = null
                  }}
                  onPointerDown={(event) => {
                    pressedWith.current = event.pointerType
                  }}
                  // A press dragged off the icon produces no click; forget it so a later key press is not mistaken for a mouse click.
                  onPointerLeave={() => {
                    pressedWith.current = null
                  }}
                  ref={triggerRef}
                />
              }
            />
          }
        >
          <Icon aria-hidden className="size-4" />
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        className={TOOLBAR_MENU_CLASS}
        // Focus goes back to the icon only while it is still in this menu (or
        // nowhere): a control the user moved to as the menu closed, such as
        // another menu just opened, keeps it. A plain ref would always pull
        // focus back and close that menu.
        finalFocus={() => {
          const focused = document.activeElement
          const isFocusLeftHere =
            focused === null ||
            focused === document.body ||
            Boolean(popupRef.current?.contains(focused))
          return isFocusLeftHere ? triggerRef.current : false
        }}
        ref={popupRef}
        side="bottom"
        sideOffset={6}
      >
        <DropdownMenuRadioGroup value={value}>
          {/* The label must sit inside the group: Base UI's group label reads the group's context. */}
          <DropdownMenuLabel>{heading}</DropdownMenuLabel>
          {options.map((option) => (
            <DropdownMenuRadioItem
              // The mark in front replaces the shared check at the far end.
              className="pe-2 **:data-[slot=dropdown-menu-radio-item-indicator]:hidden"
              closeOnClick
              disabled={option.isDisabled}
              key={option.value}
              onClick={() => onPick(option.value)}
              value={option.value}
            >
              <ToolbarRadioMark isSelected={option.value === value} />
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type ToolbarToggleItemProps = {
  icon: LucideIcon
  isActive: boolean
  /** Lit as a surface rather than an accent: the "All" item. */
  isNeutral?: boolean
  label: string
  onClick: () => void
}

function ToolbarToggleItem({
  icon: Icon,
  isActive,
  isNeutral,
  label,
  onClick,
}: ToolbarToggleItemProps) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ToolbarButton
            aria-label={label}
            aria-pressed={isActive}
            isActive={isActive}
            isNeutral={isNeutral}
            onClick={onClick}
          />
        }
      >
        <Icon aria-hidden className="size-4" />
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}

/** Keeps the icon that took focus (Tab, Shift+Tab) in view inside the sideways-scrolling group. */
const scrollFocusedIconIntoView = (event: FocusEvent<HTMLDivElement>) => {
  // React focus events cross portals: ignore a menu or popover option, which is not in the group.
  if (
    event.target instanceof Element &&
    event.currentTarget.contains(event.target)
  ) {
    // jsdom (unit tests) has no scrollIntoView.
    event.target.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }
}

type ConversationFilterToolbarProps = {
  filters: InboxUrlFilters
  /** The funnel's channel (as the request carries it): a provider AI option it cannot answer is shown off and cannot be picked. */
  channel?: ChannelType
  /** Rows loaded under the current filters: the number in the "All conversations" tooltip. */
  loadedCount: number
  /** Whether a funnel filter (channel, status, contact filter) narrows the list; "All conversations" clears it too. */
  hasAdvancedFilters: boolean
  /** Whether the member may see email addresses and phone numbers; the Phone and Email items are hidden without it. */
  canFilterByContactInfo: boolean
  /** Switches the filters of the toolbar; the rest of the URL is kept. */
  onChange: (next: InboxUrlFilters) => void
  /** "All conversations": clears every filter, the funnel's included. */
  onClearAll: () => void
}

/**
 * The quick filters under the conversation list's search row, icon only, in
 * this order: All, Unread, Comments,
 * Messages, Reviews, Phone, Email, Unreplied, Date, Source, Tasks, Tags, Needs Attention
 * (AI Insights, only while customer issues are on). An item with options shows the icon
 * and the name of the option that is in effect. The highlighted items (and the
 * count on Tags) are the only sign of what is filtered; there is no summary
 * bar and no clear button besides "All". The icons are spread evenly over the
 * row; when the pane is too narrow they shrink from 32 to 24 px, and below
 * that the row scrolls sideways with a fade on each side that hides icons.
 */
export function ConversationFilterToolbar({
  canFilterByContactInfo,
  channel,
  filters: urlFilters,
  hasAdvancedFilters,
  loadedCount,
  onChange,
  onClearAll,
}: ConversationFilterToolbarProps) {
  const t = useTranslations()
  const { edges, isRtl, ref } = useScrollEdges<HTMLDivElement>()
  // The request leaves out a provider AI option the channel cannot answer
  // (`buildConversationFilters`), so the toolbar shows the same: All.
  const filters = hasProviderAiChannelConflict({
    providerAiState: urlFilters.providerAiState,
    channel,
  })
    ? { ...urlFilters, providerAiState: undefined }
    : urlFilters

  const renderItem = (item: ToolbarItem) => {
    const name = t(item.labelKey)
    if (!item.menu) {
      return (
        <ToolbarToggleItem
          icon={item.icon}
          isActive={item.isActive(filters)}
          key={item.id}
          label={name}
          onClick={() => onChange(item.toggle(filters))}
        />
      )
    }
    const { defaultValue, options, selected } = item.menu
    const selectedValue = selected(filters)
    const inEffect = options.find((option) => option.value === selectedValue)
    return (
      <ToolbarMenuItem
        heading={name}
        icon={inEffect?.icon ?? item.icon}
        isActive={item.isActive(filters)}
        key={item.id}
        label={
          inEffect
            ? t("inboxFilters.rail.selectedOption", {
                filter: name,
                option: t(inEffect.labelKey),
              })
            : name
        }
        onPick={(value) => {
          // While the item is on, the option that is on turns it off: the only
          // way for a tap or a key press to do so. While it is off, the default
          // option is shown as selected but is not on: picking it turns the
          // item on like any other.
          if (item.isActive(filters) && value === selectedValue) {
            onChange(item.toggle(filters))
            return
          }
          const picked = options.find((option) => option.value === value)
          if (picked) {
            onChange(picked.apply(filters))
          }
        }}
        onToggle={
          item.iconOpensMenuOnly && !item.isActive(filters)
            ? undefined
            : () => onChange(item.toggle(filters))
        }
        options={options.map((option) => ({
          value: option.value,
          label: t(option.labelKey),
          isDisabled: option.isDisabled?.(channel) ?? false,
        }))}
        value={selectedValue ?? defaultValue}
      />
    )
  }

  return (
    // Base UI blocks pointer events on the page (the body) while a hover-opened menu is open, so a neighbouring icon would swallow the first click; the toolbar opts back in.
    <div className="pointer-events-auto mb-2 shrink-0 border-b pb-2">
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be the scrolling flex row (min-width, legend, border) */}
      {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: focus only bubbles up from the icon buttons inside to keep them in view; the group itself takes no input */}
      <div
        aria-label={t("inboxFilters.rail.label")}
        className="scrollbar-hide flex min-w-full items-center justify-between overflow-x-auto px-0.5 py-1"
        data-fade-end={edges.end ? "" : undefined}
        data-fade-start={edges.start ? "" : undefined}
        onFocus={scrollFocusedIconIntoView}
        ref={ref}
        role="group"
        style={scrollerStyle(edges, isRtl)}
      >
        <ToolbarToggleItem
          icon={MessagesSquareIcon}
          isActive={!(hasInboxUrlFilters(filters) || hasAdvancedFilters)}
          isNeutral
          label={t("inboxFilters.rail.all", { count: loadedCount })}
          onClick={onClearAll}
        />
        {TOOLBAR_ITEMS.filter(
          (item) => canFilterByContactInfo || !item.needsContactInfoAccess,
        ).map(renderItem)}
        <DateFilter filters={filters} onChange={onChange} />
        <SourceFilter filters={filters} onChange={onChange} />
        {renderItem(TASKS_ITEM)}
        <TagFilter filters={filters} onChange={onChange} />
        <NeedsAttentionChip filters={filters} onChange={onChange} />
      </div>
    </div>
  )
}
