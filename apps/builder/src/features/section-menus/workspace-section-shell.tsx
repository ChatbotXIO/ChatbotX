"use client"

import type {
  AdvertisingNetwork,
  HiddenFeature,
} from "@chatbotx.io/database/partials"
import { usePathname } from "next/navigation"
import { useTranslations } from "next-intl"
import { type ReactNode, useId, useState } from "react"
import { usePendingPathname } from "@/components/navigation-pending"
import {
  SectionFrame,
  SectionNav,
  SectionNavGroup,
  SectionNavItem,
  SectionPhoneRow,
  type SectionRail,
} from "@/components/section-panel"
import { isFullScreenWorkspaceRoute } from "@/components/workspace-skeletons"
import type { PermissionsInput } from "@/lib/auth/permission-routes"
import {
  findWorkspaceSection,
  type SectionId,
  type SectionMenuItem,
} from "./sections"

/**
 * Adds a section's title and menu around its pages; every other page, and one
 * this member has no menu item for, is laid out as without it.
 *
 * It wraps the pending boundary and follows the destination of a navigation, so
 * the menu stays while a section page loads. The elements around `children` are
 * the same in and out of a section (`contents` takes them out of the layout):
 * changing them would remount the page still mounted behind the skeleton.
 */
export function WorkspaceSectionShell({
  workspaceId,
  permissions,
  hiddenFeatures,
  networksWithConnection,
  scheduledForDeletion,
  defaultOpenSections,
  children,
}: {
  workspaceId: string
  permissions: PermissionsInput
  hiddenFeatures: ReadonlySet<HiddenFeature>
  networksWithConnection: ReadonlySet<AdvertisingNetwork>
  scheduledForDeletion: boolean
  defaultOpenSections: Record<SectionId, boolean>
  children: ReactNode
}) {
  const t = useTranslations()
  const currentPathname = usePathname()
  const pathname = usePendingPathname() ?? currentPathname
  const [openSections, setOpenSections] = useState(defaultOpenSections)
  const navId = useId()
  const section = isFullScreenWorkspaceRoute(pathname)
    ? undefined
    : findWorkspaceSection({
        workspaceId,
        permissions,
        hiddenFeatures,
        networksWithConnection,
        scheduledForDeletion,
        pathname,
      })
  const isOpen = section !== undefined && openSections[section.id]
  const rail: SectionRail = isOpen ? "belowXl" : "always"

  const renderNav = ({
    id,
    titleKey,
    groups,
    activeItem,
  }: NonNullable<typeof section>) => {
    const renderItem = (
      item: SectionMenuItem,
      options: { className?: string; rail?: SectionRail },
    ) => (
      <SectionNavItem
        badge={item.badgeKey && t(item.badgeKey)}
        className={options.className}
        disabled={item.disabled}
        disabledTooltip={t("workspace.deletion.navDisabledTooltip")}
        href={item.url}
        icon={item.icon}
        isActive={item.url === activeItem.url}
        key={item.url}
        label={t(item.labelKey)}
        rail={options.rail}
      />
    )

    return (
      <>
        <SectionNav id={navId} label={t(titleKey)} rail={rail}>
          {groups.map((group) => (
            <SectionNavGroup
              key={group.labelKey ?? `${id}-lead`}
              label={group.labelKey && t(group.labelKey)}
              rail={rail}
            >
              {group.items.map((item) => renderItem(item, { rail }))}
            </SectionNavGroup>
          ))}
        </SectionNav>
        <SectionPhoneRow label={t(titleKey)} selectionKey={activeItem.url}>
          {groups.flatMap((group) =>
            group.items.map((item) =>
              renderItem(item, { className: "shrink-0 whitespace-nowrap" }),
            ),
          )}
        </SectionPhoneRow>
      </>
    )
  }

  return (
    <SectionFrame
      section={
        section && {
          cookie: section.cookie,
          flatPageCards: section.flatPageCards,
          isOpen,
          nav: renderNav(section),
          navId,
          onOpenChange: (open) =>
            setOpenSections((current) => ({ ...current, [section.id]: open })),
          title: t(section.titleKey),
        }
      }
    >
      {children}
    </SectionFrame>
  )
}
