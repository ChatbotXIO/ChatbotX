"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@chatbotx.io/ui/components/ui/tooltip"
import { Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import type { FormEventHandler, ReactNode } from "react"

interface PlatformHiddenListItem {
  /** Whether the item is hidden (checked). */
  checked: boolean
  /** The platform already hides it: shown checked and locked, a reseller never widens. */
  forcedByPlatform: boolean
  id: string
  label: ReactNode
  onCheckedChange: (checked: boolean) => void
}

/** The card both platform settings share: a titled list of "hide this" checkboxes with one Save. */
export function PlatformHiddenListCard({
  description,
  hiddenByPlatformLabel,
  hint,
  isSubmitting,
  items,
  onSubmit,
  title,
}: {
  description: string
  hiddenByPlatformLabel: string
  hint: string
  isSubmitting: boolean
  items: readonly PlatformHiddenListItem[]
  onSubmit: FormEventHandler<HTMLFormElement>
  title: string
}) {
  const t = useTranslations()

  return (
    <form className="flex flex-col gap-4" onSubmit={onSubmit}>
      <Card>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <ul className="flex flex-col gap-3">
            {items.map((item) => {
              const row = (
                <li className="flex items-center gap-3" key={item.id}>
                  <Checkbox
                    checked={item.checked}
                    disabled={item.forcedByPlatform}
                    id={item.id}
                    onCheckedChange={(value) =>
                      item.onCheckedChange(value === true)
                    }
                  />
                  <Label
                    className="flex flex-1 cursor-pointer items-center gap-2 font-normal"
                    htmlFor={item.id}
                  >
                    {item.label}
                  </Label>
                </li>
              )
              if (!item.forcedByPlatform) {
                return row
              }
              return (
                <Tooltip key={item.id}>
                  <TooltipTrigger render={row} />
                  <TooltipContent>{hiddenByPlatformLabel}</TooltipContent>
                </Tooltip>
              )
            })}
          </ul>
          <p className="text-muted-foreground text-xs">{hint}</p>
        </CardContent>
        <CardFooter className="justify-end">
          <Button disabled={isSubmitting} type="submit">
            {isSubmitting && <Loader2Icon className="size-4 animate-spin" />}
            {t("actions.save")}
          </Button>
        </CardFooter>
      </Card>
    </form>
  )
}
