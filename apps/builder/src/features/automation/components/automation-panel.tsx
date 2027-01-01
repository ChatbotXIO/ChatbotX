"use client"

import { cn } from "@chatbotx.io/ui/lib/utils"
import Link from "next/link"
import { useTranslations } from "next-intl"
import { useEffect, useRef } from "react"
import {
  SectionPanel,
  sectionPanelItemClassName,
} from "@/components/section-panel"
import type { buildAutomationMenu } from "../lib/automation-menu"

type AutomationMenu = ReturnType<typeof buildAutomationMenu>

type AutomationNavProps = {
  items: AutomationMenu["items"]
  activeItem: NonNullable<AutomationMenu["activeItem"]>
}

function AutomationLink({
  item,
  isActive,
  className,
}: {
  item: AutomationMenu["items"][number]
  isActive: boolean
  className: string
}) {
  const t = useTranslations()

  return (
    <Link
      aria-current={isActive ? "page" : undefined}
      className={cn(
        sectionPanelItemClassName(isActive),
        "min-h-9 py-2",
        className,
      )}
      href={item.url}
    >
      <item.icon aria-hidden="true" className="size-4 shrink-0" />
      {t(item.labelKey)}
    </Link>
  )
}

/** The section menu beside the page from `md` up. */
export function AutomationPanel({
  items,
  activeItem,
  onCollapse,
}: AutomationNavProps & { onCollapse: () => void }) {
  const t = useTranslations()

  return (
    <SectionPanel
      className="hidden md:flex"
      collapseIconClassName="rtl:rotate-180"
      collapseLabel={t("actions.collapse")}
      navLabel={t("automation.title")}
      onCollapse={onCollapse}
      title={t("automation.title")}
    >
      {items.map((item) => (
        <AutomationLink
          className="w-full"
          isActive={item === activeItem}
          item={item}
          key={item.url}
        />
      ))}
    </SectionPanel>
  )
}

/** The section menu on phones: one scrollable row above the page. */
export function AutomationPhoneRow({ items, activeItem }: AutomationNavProps) {
  const t = useTranslations()
  const rowRef = useRef<HTMLElement>(null)
  const activeUrl = activeItem.url

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new active item is the signal to centre again.
  useEffect(() => {
    const row = rowRef.current
    const current = row?.querySelector('[aria-current="page"]')
    if (!(row && current)) {
      return
    }
    // Observed, not measured once: the row has no size while hidden from `md`
    // up, and the link widens when the web font loads. Both need centring again;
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
  }, [activeUrl])

  return (
    <nav
      aria-label={t("automation.title")}
      className="scrollbar-hide flex shrink-0 gap-1 overflow-x-auto border-b px-4 py-2 md:hidden"
      ref={rowRef}
    >
      {items.map((item) => (
        <AutomationLink
          className="shrink-0 whitespace-nowrap"
          isActive={item === activeItem}
          item={item}
          key={item.url}
        />
      ))}
    </nav>
  )
}
