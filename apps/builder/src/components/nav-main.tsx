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

function NavItemContent({
  item,
  className,
  isActive,
  isDisabled,
  isCrossZone,
  onNavigate,
}: {
  item: NavItem
  className: string
  isActive: boolean
  isDisabled: boolean
  isCrossZone: boolean
  onNavigate: () => void
}) {
  const label = (
    <>
      {item.icon && <item.icon className="size-5 shrink-0" />}
      <span className="truncate">{item.title}</span>
      {item.badge ? (
        <Badge
          className="ms-auto px-1.5 text-[0.625rem] uppercase group-data-[collapsible=icon]:hidden"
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
}: {
  items: NavItem[]
  label?: string
  crossZone?: boolean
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
      <SidebarMenu>
        {items.map((item) => {
          const isActive = item.isActive ?? pathname.startsWith(item.url)
          const linkClass = `flex w-full items-center gap-2 p-2 ${isActive ? "dark:text-gray-50" : "dark:text-gray-400"}`
          const isDisabled = Boolean(item.disabled)
          return (
            <SidebarMenuItem key={item.title}>
              <SidebarMenuButton
                aria-disabled={isDisabled}
                className="h-9 cursor-pointer p-0"
                isActive={isActive}
                tooltip={isDisabled ? disabledTooltip : navItemTooltip(item)}
              >
                <NavItemContent
                  className={linkClass}
                  isActive={isActive}
                  isCrossZone={crossZone || Boolean(item.crossZone)}
                  isDisabled={isDisabled}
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
