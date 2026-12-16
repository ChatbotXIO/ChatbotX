"use client"

import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@chatbotx.io/ui/components/ui/sidebar"
import { ChevronLeftIcon, type LucideIcon } from "lucide-react"
import { usePathname } from "next/navigation"
import {
  type MouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react"
import { NavMain } from "@/components/nav-main"

interface SectionMenuGroup {
  items: { title: string; url: string; icon: LucideIcon; badge?: string }[]
  /** Absent for a group shown without a heading. */
  label?: string
}

/** A sidebar menu that replaces the main one while the route is under `routePrefix`. */
interface SectionMenu {
  /** Label and tooltip of the button that returns to the main menu. */
  backLabel: string
  groups: SectionMenuGroup[]
  routePrefix: string
  /** Accessible name of the menu. */
  title: string
}

/** The menu whose `routePrefix` (ending in `/`) the pathname is under. */
const findSectionMenu = (
  menus: readonly SectionMenu[],
  pathname: string,
): SectionMenu | undefined =>
  menus.find((menu) => pathname.startsWith(menu.routePrefix))

export function SidebarSectionMenu({
  menus,
  disabled = false,
  disabledTooltip,
  children,
}: {
  menus: readonly SectionMenu[]
  /** Items render disabled (workspace scheduled for deletion). */
  disabled?: boolean
  disabledTooltip?: string
  /** The main menu, shown when no section menu applies or Back was pressed. */
  children: ReactNode
}) {
  const pathname = usePathname()
  // The route decides which menu shows; "Back" only overrides it until the
  // next pathname change (link, back/forward, direct entry), so the override is
  // dropped during render when the pathname moves rather than in an effect.
  const [state, setState] = useState<{
    pathname: string
    override: "main" | null
  }>({ pathname, override: null })
  if (state.pathname !== pathname) {
    setState({ pathname, override: null })
  }
  const override = state.pathname === pathname ? state.override : null

  const mainRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (override === "main") {
      // The first main item, even when disabled items render as spans.
      const main = mainRef.current
      const first =
        main?.querySelector<HTMLElement>("a[href]") ??
        main?.querySelector<HTMLElement>("[data-sidebar='menu-button']")
      first?.focus()
    }
  }, [override])

  // A link into a section from the main menu may keep the same pathname (the
  // page already open under Back); the pathname-based reset would not fire.
  const resetOverrideOnSectionLink = (event: MouseEvent<HTMLElement>) => {
    // A modified click opens a new tab; this tab stays where it is.
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    const href = (event.target as Element)
      .closest("a[href]")
      ?.getAttribute("href")
    if (href && menus.some((entry) => href.startsWith(entry.routePrefix))) {
      setState({ pathname, override: null })
    }
  }

  const menu =
    override === "main" ? undefined : findSectionMenu(menus, pathname)
  if (!menu) {
    return (
      <div
        className="contents"
        onClickCapture={resetOverrideOnSectionLink}
        ref={mainRef}
      >
        {children}
      </div>
    )
  }

  return (
    <>
      <SidebarGroup className="pb-0">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              className="h-10 cursor-pointer"
              onClick={() => setState({ pathname, override: "main" })}
              tooltip={menu.backLabel}
              type="button"
            >
              <ChevronLeftIcon className="size-5 shrink-0 rtl:rotate-180" />
              <span className="truncate">{menu.backLabel}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroup>
      <nav aria-label={menu.title}>
        {menu.groups.map((group) => (
          <NavMain
            disabledTooltip={disabledTooltip}
            items={group.items.map((item) => ({ ...item, disabled }))}
            key={group.items[0]?.url}
            label={group.label}
          />
        ))}
      </nav>
    </>
  )
}
