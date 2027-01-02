"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@chatbotx.io/ui/components/ui/sidebar"
import { cn } from "@chatbotx.io/ui/lib/utils"
import type { LucideIcon } from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"

type NavItem = {
  title: string
  url: string
  icon?: LucideIcon
  /** When set, decides the highlight instead of the `url` prefix rule. */
  isActive?: boolean
  items?: { title: string; url: string }[]
  crossZone?: boolean
  disabled?: boolean
  badge?: string
}

/** The collapsed rail hides the tag, so the tooltip it shows instead carries it. */
export const navItemTooltip = (
  item: Pick<NavItem, "badge" | "title">,
): string => (item.badge ? `${item.title} (${item.badge})` : item.title)

// The large rows of the workspace menu: 48px (taller when the label wraps) with
// a 24px icon in a 32px box, and a 40px square on the collapsed rail.
const LARGE_BUTTON_CLASS =
  "h-auto min-h-12 rounded-[10px] text-muted-foreground hover:bg-foreground/5 hover:text-foreground data-[active=true]:bg-foreground/10 data-[active=true]:font-normal data-[active=true]:text-foreground group-data-[collapsible=icon]:size-10! group-data-[collapsible=icon]:min-h-10"
const LARGE_ROW_CLASS =
  "flex w-full items-center gap-2 p-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-1"

function NavItemContent({
  item,
  className,
  isActive,
  isDisabled,
  isCrossZone,
  isLarge,
  onNavigate,
}: {
  item: NavItem
  className: string
  isActive: boolean
  isDisabled: boolean
  isCrossZone: boolean
  isLarge: boolean
  onNavigate: () => void
}) {
  const label = (
    <>
      {item.icon &&
        (isLarge ? (
          <span className="flex size-8 shrink-0 items-center justify-center">
            <item.icon className="size-6" />
          </span>
        ) : (
          <item.icon className="size-5 shrink-0" />
        ))}
      <span
        className={
          isLarge
            ? // Off the rail, but still the link's accessible name.
              "min-w-0 flex-1 whitespace-normal break-words leading-5 group-data-[collapsible=icon]:sr-only"
            : "truncate"
        }
      >
        {item.title}
      </span>
      {item.badge ? (
        <Badge
          className="ms-auto shrink-0 px-1.5 text-[0.625rem] uppercase group-data-[collapsible=icon]:hidden"
          variant="secondary"
        >
          {item.badge}
        </Badge>
      ) : null}
    </>
  )

  if (isDisabled) {
    return <span className={className}>{label}</span>
  }

  if (isCrossZone) {
    // Cross-zone: use <a> to force full navigation outside the Next router
    return (
      <a
        className={className}
        href={item.url}
        onClick={onNavigate}
        rel="noopener noreferrer"
        target="_blank"
      >
        {label}
      </a>
    )
  }

  return (
    <Link
      aria-current={isActive ? "page" : undefined}
      className={className}
      href={item.url}
      onClick={onNavigate}
    >
      {label}
    </Link>
  )
}

export function NavMain({
  items,
  label,
  crossZone = false,
  disabledTooltip,
  isLarge = false,
}: {
  items: NavItem[]
  label?: string
  crossZone?: boolean
  /** Taller rows with larger icons and no gap between them. */
  isLarge?: boolean
  disabledTooltip?: string
}) {
  const pathname = usePathname()
  const { setOpenMobile } = useSidebar()

  // On mobile the sidebar is a Sheet rendered over the page. Navigating leaves
  // it open on top of the destination, so close it as the link is followed.
  // No-op on desktop, where `openMobile` is not read.
  const closeMobileSidebar = () => setOpenMobile(false)

  return (
    <SidebarGroup>
      {label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}
      <SidebarMenu className={isLarge ? "gap-0" : undefined}>
        {items.map((item) => {
          const isActive = item.isActive ?? pathname.startsWith(item.url)
          const linkClass = isLarge
            ? LARGE_ROW_CLASS
            : `flex w-full items-center gap-2 p-2 ${isActive ? "dark:text-gray-50" : "dark:text-gray-400"}`
          const isDisabled = Boolean(item.disabled)
          return (
            <SidebarMenuItem key={item.title}>
              <SidebarMenuButton
                aria-disabled={isDisabled}
                className={cn(
                  "cursor-pointer p-0",
                  isLarge ? LARGE_BUTTON_CLASS : "h-9",
                )}
                isActive={isActive}
                tooltip={isDisabled ? disabledTooltip : navItemTooltip(item)}
              >
                <NavItemContent
                  className={linkClass}
                  isActive={isActive}
                  isCrossZone={crossZone || Boolean(item.crossZone)}
                  isDisabled={isDisabled}
                  isLarge={isLarge}
                  item={item}
                  onNavigate={closeMobileSidebar}
                />
              </SidebarMenuButton>
            </SidebarMenuItem>
          )
        })}
      </SidebarMenu>
    </SidebarGroup>
  )
}
