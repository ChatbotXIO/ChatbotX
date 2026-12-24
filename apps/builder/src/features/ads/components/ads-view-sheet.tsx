"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@chatbotx.io/ui/components/ui/sheet"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useTranslations } from "next-intl"
import { useId } from "react"

/**
 * The side panel the member shapes their Ads view in (columns, Overview
 * cards): every change is saved at once, Reset goes back to the defaults and
 * Done only closes, so closing never changes the page under it.
 */
export function AdsViewSheet({
  children,
  description,
  onOpenChange,
  onReset,
  open,
  title,
}: {
  children: React.ReactNode
  description?: string
  onOpenChange: (open: boolean) => void
  onReset: () => void
  open: boolean
  title: string
}) {
  const t = useTranslations()
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="border-b">
          <SheetTitle>{title}</SheetTitle>
          {description ? (
            <SheetDescription>{description}</SheetDescription>
          ) : null}
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          {children}
        </div>
        <SheetFooter className="flex-row justify-end border-t">
          <Button onClick={onReset} type="button" variant="outline">
            {t("ads.viewPreferences.reset")}
          </Button>
          <Button onClick={() => onOpenChange(false)} type="button">
            {t("ads.viewPreferences.done")}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

/** One choice of the panel: its name, its one-line help and its switch. */
export function AdsViewToggle({
  checked,
  disabled,
  help,
  label,
  onCheckedChange,
}: {
  checked: boolean
  /** The last column or card cannot be turned off. */
  disabled?: boolean
  help: string | null
  label: string
  onCheckedChange: (checked: boolean) => void
}) {
  const id = useId()
  return (
    <li className="flex items-start justify-between gap-3 py-2">
      <label className="flex min-w-0 flex-col" htmlFor={id}>
        <span className="font-medium text-sm">{label}</span>
        {help ? (
          <span className="text-muted-foreground text-xs">{help}</span>
        ) : null}
      </label>
      <Switch
        checked={checked}
        className="mt-1"
        disabled={disabled}
        id={id}
        onCheckedChange={onCheckedChange}
      />
    </li>
  )
}
