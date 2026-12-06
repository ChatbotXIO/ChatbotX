import { Label } from "@chatbotx.io/ui/components/ui/label"
import type { ReactElement, ReactNode } from "react"

type SettingRowProps = {
  label: string
  description?: ReactNode
  readMoreUrl?: string
  children: ReactElement
}

export const SettingRow = (props: SettingRowProps) => {
  const { label, description, children } = props
  return (
    // A four-column split is unreadable on a phone: label, control and
    // description each end up a sliver wide. Stack them instead, and restore
    // the desktop split from `md` up.
    <div className="grid grid-cols-1 items-start gap-2 md:grid-cols-4 md:gap-4">
      <div className="flex flex-col justify-center gap-1.5 md:min-h-9">
        <Label>{label}</Label>
      </div>
      <div className="flex flex-col justify-center md:min-h-9">{children}</div>
      {description && (
        <div className="wrap-break-words flex flex-col gap-1 text-muted-foreground text-sm md:col-span-2 md:mt-2">
          {description}
        </div>
      )}
    </div>
  )
}
