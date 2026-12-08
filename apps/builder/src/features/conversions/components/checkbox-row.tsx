"use client"

import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { type ReactNode, useId } from "react"

type CheckboxRowProps = {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  children: ReactNode
  /** A second line under the label. */
  hint?: ReactNode
  className?: string
}

/** A checkbox with its clickable label (and optional hint), tied together for assistive technology. */
export function CheckboxRow({
  checked,
  onCheckedChange,
  disabled,
  children,
  hint,
  className,
}: CheckboxRowProps) {
  const id = useId()
  return (
    <div className={cn("flex items-start gap-2 text-sm", className)}>
      <Checkbox
        checked={checked}
        className="mt-0.5"
        disabled={disabled}
        id={id}
        onCheckedChange={onCheckedChange}
      />
      <Label
        className="flex flex-col items-start gap-0.5 font-normal"
        htmlFor={id}
      >
        {children}
        {hint ? (
          <span className="text-muted-foreground text-xs">{hint}</span>
        ) : null}
      </Label>
    </div>
  )
}
