import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import type { ReactNode } from "react"

/** One card of settings, a line between each. */
export const SettingList = ({ children }: { children: ReactNode }) => (
  <div className="divide-y rounded-lg border bg-card">{children}</div>
)

/** A block of a `SettingList` that is not a switch (a text field, a group of fields). */
export const SettingBlock = ({ children }: { children: ReactNode }) => (
  <div className="space-y-3 p-3">{children}</div>
)

/** A setting turned on or off: its name and hint, the switch at the end, and what it opens underneath. */
export const SettingSwitch = ({
  checked,
  children,
  disabled,
  hint,
  label,
  onCheckedChange,
}: {
  checked: boolean
  children?: ReactNode
  disabled: boolean
  hint?: ReactNode
  label: string
  onCheckedChange: (checked: boolean) => void
}) => (
  <div className="space-y-3 p-3">
    {/* biome-ignore lint/a11y/noLabelWithoutControl: the Switch renders the control */}
    <label className="flex items-center justify-between gap-4 text-sm">
      <span className="min-w-0 space-y-0.5">
        <span className="block font-medium">{label}</span>
        {hint ? (
          <span className="block text-muted-foreground text-xs">{hint}</span>
        ) : null}
      </span>
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </label>
    {children}
  </div>
)
