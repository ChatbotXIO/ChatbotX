"use client"

import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { PlatformKeyConfirmDialog } from "./platform-key-confirm-dialog"

type PlatformKeySwitchProps = {
  /** Whether the workspace currently runs on the platform key. */
  checked: boolean
  /** Called with the new state; turning it on only after the user confirms. */
  onCheckedChange: (checked: boolean) => void
}

/**
 * "Use the platform key" ON/OFF. Turning it ON asks for confirmation first and
 * stays OFF until the user confirms; turning it OFF needs no question.
 */
export function PlatformKeySwitch({
  checked,
  onCheckedChange,
}: PlatformKeySwitchProps) {
  const t = useTranslations("integrations.platformSource")
  const id = useId()
  const [confirmOpen, setConfirmOpen] = useState(false)

  return (
    <div className="flex items-start justify-between gap-4">
      <div className="space-y-1">
        <Label htmlFor={id}>{t("platform")}</Label>
        <p className="text-muted-foreground text-sm">
          {t("platformDescription")}
        </p>
      </div>
      <Switch
        checked={checked}
        id={id}
        onCheckedChange={(next) =>
          next ? setConfirmOpen(true) : onCheckedChange(false)
        }
      />
      <PlatformKeyConfirmDialog
        onConfirm={() => onCheckedChange(true)}
        onOpenChange={setConfirmOpen}
        open={confirmOpen}
      />
    </div>
  )
}
