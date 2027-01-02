"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  type LucideIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
} from "lucide-react"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { type ReactElement, type ReactNode, useEffect, useRef } from "react"
import { SHELL_BLEED_CLASS } from "@/components/full-bleed"
import { SECTION_PANEL_COOKIE_MAX_AGE, setClientCookie } from "@/lib/cookies"

// The pieces of a section menu: a title strip over a column of rows. The column
// is a rail of icons below `xl` (and above it once collapsed), and one
// scrollable row below `lg`.

// A section's layout: the strip, then the menu and the content. The content has
// its own spacing instead of `SHELL_CONTENT_CLASS`: a centred column of bounded
// width beside the menu, with wider padding from `xl` up. Every level of the
// chain is `min-h-0`, so a page that scrolls inside itself can.
const SECTION_OUTER_CLASS = "flex min-h-0 min-w-0 flex-1 flex-col"
const SECTION_BODY_CLASS = "flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row"
const SECTION_CONTENT_CLASS =
  "flex min-h-0 min-w-0 flex-1 flex-col p-4 md:p-6 xl:ps-8 xl:pe-12 xl:pt-0 xl:pb-8"
const SECTION_CONTAINER_CLASS =
  "mx-auto flex min-h-0 w-full max-w-[1600px] flex-1 flex-col gap-4 xl:pt-6"

/**
 * When a row shows as its mark alone, named by a tooltip: `never` in the row
 * below `lg`; `belowXl` in an open column; `always` in a collapsed one.
 */
export type SectionRail = "never" | "belowXl" | "always"

const RAIL_CLASSES: Record<
  SectionRail,
  { row: string; label: string; extra: string }
> = {
  never: { row: "", label: "", extra: "" },
  belowXl: {
    row: "max-xl:size-10 max-xl:justify-center max-xl:self-center max-xl:p-0",
    label: "max-xl:sr-only",
    extra: "max-xl:hidden",
  },
  always: {
    row: "size-10 justify-center self-center p-0",
    label: "sr-only",
    extra: "hidden",
  },
}

/** The strip across the top of a section. */
function SectionHeader({
  title,
  action,
}: {
  title: string
  action?: ReactNode
}) {
  return (
    <div className="flex min-h-[59px] shrink-0 items-center justify-between gap-2 border-b px-4 md:px-6 lg:px-10">
      <h2 className="min-w-0 break-words font-bold text-xl md:text-2xl md:leading-9">
        {title}
      </h2>
      {action}
    </div>
  )
}

/** Collapses the column to its rail and reopens it. */
function SectionToggle({
  isOpen,
  navId,
  onToggle,
}: {
  isOpen: boolean
  navId: string
  onToggle: () => void
}) {
  const t = useTranslations()
  const Icon = isOpen ? PanelLeftCloseIcon : PanelLeftOpenIcon

  return (
    // From `xl` only: narrower screens have the rail or the row.
    <Button
      aria-controls={navId}
      aria-expanded={isOpen}
      aria-label={t(isOpen ? "actions.collapse" : "actions.expand")}
      className="hidden xl:inline-flex"
      onClick={onToggle}
      size="icon"
      variant="ghost"
    >
      <Icon aria-hidden="true" className="rtl:rotate-180" />
    </Button>
  )
}

interface SectionFrameSection {
  /** Remembers whether the column is open. */
  cookie: string
  /** Its pages' frame cards (`Card pageFrame`) lie flat in the content column. */
  flatPageCards?: boolean
  isOpen: boolean
  /** The menu: a `SectionNav` with this `navId`, and its `SectionPhoneRow`. */
  nav: ReactNode
  navId: string
  onOpenChange: (open: boolean) => void
  title: string
}

/**
 * Lays a section out around `children`. Without a `section` every wrapper is
 * `contents` and stays in place, so moving in or out of one never remounts them.
 */
export function SectionFrame({
  section,
  children,
}: {
  section?: SectionFrameSection
  children: ReactNode
}) {
  const toggle = ({ cookie, isOpen, onOpenChange }: SectionFrameSection) => {
    onOpenChange(!isOpen)
    setClientCookie(cookie, String(!isOpen), SECTION_PANEL_COOKIE_MAX_AGE)
  }

  return (
    <div
      className={
        section ? cn(SHELL_BLEED_CLASS, SECTION_OUTER_CLASS) : "contents"
      }
    >
      {section && (
        <SectionHeader
          action={
            <SectionToggle
              isOpen={section.isOpen}
              navId={section.navId}
              onToggle={() => toggle(section)}
            />
          }
          title={section.title}
        />
      )}
      <div className={section ? SECTION_BODY_CLASS : "contents"}>
        {section?.nav}
        <div
          className={section ? SECTION_CONTENT_CLASS : "contents"}
          data-card-surface={section?.flatPageCards ? "flat" : undefined}
        >
          <div className={section ? SECTION_CONTAINER_CLASS : "contents"}>
            {children}
          </div>
        </div>
      </div>
    </div>
  )
}

/** A row's text: it wraps rather than being cut. On the rail it is only read out. */
export function SectionNavLabel({
  rail = "never",
  children,
}: {
  rail?: SectionRail
  children: ReactNode
}) {
  return (
    <span
      className={cn(
        "min-w-0 flex-1 break-words leading-5",
        RAIL_CLASSES[rail].label,
      )}
    >
      {children}
    </span>
  )
}

/** The column beside the page from `lg` up. */
export function SectionNav({
  id,
  label,
  rail,
  children,
}: {
  id: string
  label: string
  rail: SectionRail
  children: ReactNode
}) {
  return (
    // Either way a row's icon starts where the strip's title does.
    <aside
      className={cn(
        "hidden shrink-0 pt-6 lg:block",
        rail === "always" ? "ms-5 w-14" : "ms-5 w-14 xl:ms-8 xl:w-60",
      )}
    >
      <nav aria-label={label} className="flex flex-col" id={id}>
        {children}
      </nav>
    </aside>
  )
}

export function SectionNavGroup({
  label,
  rail,
  children,
}: {
  label?: string
  rail: SectionRail
  children: ReactNode
}) {
  return (
    <div className="flex flex-col">
      {label && (
        <>
          {/* The rail has no room for the heading: a line separates the group. */}
          <hr className={cn("mx-3 my-1", rail === "belowXl" && "xl:hidden")} />
          <h3
            className={cn(
              "px-2 pt-4 pb-1 text-muted-foreground text-xs",
              RAIL_CLASSES[rail].extra,
            )}
          >
            {label}
          </h3>
        </>
      )}
      {children}
    </div>
  )
}

/** The classes of a rail row, for a caller that builds its own rows. */
export function sectionRailRowClassName(rail: SectionRail): string {
  return RAIL_CLASSES[rail].row
}

/** Names a rail row beside it, on hover and keyboard focus. */
export function SectionRailTooltip({
  rail,
  text,
  children,
}: {
  rail: SectionRail
  text: string
  children: ReactElement<Record<string, unknown>>
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent
        className={rail === "belowXl" ? "xl:hidden" : undefined}
        side="inline-end"
      >
        {text}
      </TooltipContent>
    </Tooltip>
  )
}

export function sectionNavItemClassName(isActive: boolean): string {
  return cn(
    "flex min-h-9 items-center gap-2 rounded-[6px] p-2 font-normal text-foreground text-sm transition-colors",
    isActive ? "bg-foreground/10" : "hover:bg-foreground/5",
  )
}

/** One page of a section. A disabled one stays readable, with the reason in a tooltip. */
export function SectionNavItem({
  href,
  label,
  icon: Icon,
  badge,
  isActive,
  rail = "never",
  disabled = false,
  disabledTooltip,
  className,
}: {
  href: string
  label: string
  icon: LucideIcon
  badge?: string
  isActive: boolean
  rail?: SectionRail
  disabled?: boolean
  disabledTooltip?: string
  className?: string
}) {
  const content = (
    <>
      <Icon
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
      <SectionNavLabel rail={rail}>{label}</SectionNavLabel>
      {badge && (
        <Badge
          className={cn(
            "shrink-0 px-1.5 text-[0.625rem] uppercase",
            RAIL_CLASSES[rail].extra,
          )}
          variant="secondary"
        >
          {badge}
        </Badge>
      )}
    </>
  )
  const rowClassName = cn(
    sectionNavItemClassName(isActive),
    RAIL_CLASSES[rail].row,
    className,
  )

  if (disabled) {
    return (
      <Tooltip>
        <TooltipTrigger
          aria-current={isActive ? "page" : undefined}
          aria-disabled="true"
          className={cn(
            rowClassName,
            "cursor-default text-start opacity-50",
            !isActive && "hover:bg-transparent",
          )}
        >
          {content}
        </TooltipTrigger>
        <TooltipContent side={rail === "never" ? "top" : "inline-end"}>
          {/* A rail row shows no name, so its tooltip gives it. */}
          {rail !== "never" && (
            <span className={rail === "belowXl" ? "xl:hidden" : undefined}>
              {label} ·
            </span>
          )}
          {disabledTooltip}
        </TooltipContent>
      </Tooltip>
    )
  }

  const link = (
    <Link
      aria-current={isActive ? "page" : undefined}
      className={rowClassName}
      href={href}
    >
      {content}
    </Link>
  )

  if (rail === "never") {
    return link
  }

  return (
    <SectionRailTooltip
      rail={rail}
      text={badge ? `${label} · ${badge}` : label}
    >
      {link}
    </SectionRailTooltip>
  )
}

/**
 * The section menu below `lg`: one scrollable row that keeps the selected item
 * (`aria-current` or `aria-pressed`) in the middle. `selectionKey` changes with
 * the selection.
 */
export function SectionPhoneRow({
  label,
  selectionKey,
  children,
}: {
  label: string
  selectionKey: string
  children: ReactNode
}) {
  const rowRef = useRef<HTMLElement>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new selection is the signal to centre again.
  useEffect(() => {
    const row = rowRef.current
    const current = row?.querySelector(
      '[aria-current="page"], [aria-pressed="true"]',
    )
    if (!(row && current)) {
      return
    }
    // Observed, not measured once: the row has no size while hidden from `lg`
    // up, and the item widens when the web font loads. Both need centring again;
    // scrolling resizes neither, so it cannot loop.
    const observer = new ResizeObserver(() => {
      const rowRect = row.getBoundingClientRect()
      const currentRect = current.getBoundingClientRect()
      // Only the row scrolls (`scrollIntoView` would move the page too), and
      // the offset between the two centres works in both text directions.
      row.scrollLeft +=
        currentRect.left +
        currentRect.width / 2 -
        (rowRect.left + rowRect.width / 2)
    })
    observer.observe(row)
    observer.observe(current)
    return () => observer.disconnect()
  }, [selectionKey])

  return (
    <nav
      aria-label={label}
      className="scrollbar-hide flex shrink-0 gap-1 overflow-x-auto border-b px-4 py-2 md:px-6 lg:hidden"
      ref={rowRef}
    >
      {children}
    </nav>
  )
}
