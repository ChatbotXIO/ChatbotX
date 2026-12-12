"use client"

import type { ConversationBotCategory } from "@chatbotx.io/database/partials"
import { Button } from "@chatbotx.io/ui/components/ui/button"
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
import { BotIcon, type LucideIcon, UserCogIcon, UserIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useState } from "react"
import type { InboxUrlFilters } from "../../lib/conversation-filter-url"
import { TOOLBAR_MENU_CLASS, ToolbarRadioMark } from "./toolbar-button"

const OPTIONS: readonly {
  value: ConversationBotCategory
  icon: LucideIcon
}[] = [
  { value: "all", icon: UserCogIcon },
  { value: "bot", icon: BotIcon },
  { value: "human", icon: UserIcon },
]

type HandledByFilterProps = {
  filters: InboxUrlFilters
  onChange: (next: InboxUrlFilters) => void
}

/**
 * The header's Handled by menu (All / Bot / Human): the old select as an icon
 * that shows the selected option. It is independent of the Messages item's
 * provider AI options. A link's `aiState` (no control, refused next to Bot or
 * Human) is cleared by picking one. Not counted by the funnel's badge.
 */
export function HandledByFilter({ filters, onChange }: HandledByFilterProps) {
  const t = useTranslations()
  const [isOpen, setIsOpen] = useState(false)
  const selected = filters.botCategory ?? "all"
  const current = OPTIONS.find((option) => option.value === selected)
  const Icon = current?.icon ?? UserCogIcon
  const name = t("inboxFilters.rail.handledBy")
  const label = t("inboxFilters.rail.selectedOption", {
    filter: name,
    option: t(`fields.botCategory.options.${selected}`),
  })
  const isActive = selected !== "all"
  return (
    <DropdownMenu onOpenChange={setIsOpen} open={isOpen}>
      <Tooltip disabled={isOpen}>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={label}
                  className="px-2"
                  size="sm"
                  variant="outline"
                />
              }
            />
          }
        >
          <Icon aria-hidden className={isActive ? "text-primary" : ""} />
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
      {/* Same card, heading and rows as the toolbar's menus. */}
      <DropdownMenuContent
        align="end"
        className={TOOLBAR_MENU_CLASS}
        side="bottom"
        sideOffset={6}
      >
        <DropdownMenuRadioGroup value={selected}>
          {/* The label must sit inside the group: Base UI's group label reads the group's context. */}
          <DropdownMenuLabel>{name}</DropdownMenuLabel>
          {OPTIONS.map((option) => (
            <DropdownMenuRadioItem
              // The mark in front replaces the shared check at the far end.
              className="pe-2 **:data-[slot=dropdown-menu-radio-item-indicator]:hidden"
              closeOnClick
              key={option.value}
              onClick={() =>
                onChange({
                  ...filters,
                  aiState: undefined,
                  botCategory:
                    option.value === "all" ? undefined : option.value,
                })
              }
              value={option.value}
            >
              <ToolbarRadioMark isSelected={option.value === selected} />
              {t(`fields.botCategory.options.${option.value}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
