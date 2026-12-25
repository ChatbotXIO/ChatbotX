"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { CopyIcon, EyeIcon, EyeOffIcon } from "lucide-react"
import { useTranslations } from "next-intl"
import { useId, useState } from "react"
import { useClipboard } from "@/hooks/use-clipboard"

type CopyableFieldProps = {
  label: string
  value: string
  /** A secret (a verify token): masked until the person asks to see it; Copy still copies it. */
  secret?: boolean
}

const MASK = "•".repeat(24)

/** A read-only value (a webhook URL, a verify token) with a copy button. */
export function CopyableField({
  label,
  value,
  secret = false,
}: CopyableFieldProps) {
  const t = useTranslations()
  const { handleCopy } = useClipboard()
  const id = useId()
  const [isVisible, setIsVisible] = useState(false)
  const isMasked = secret && !isVisible

  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          {/* A text input on purpose: a password input would be offered to password managers. */}
          <Input
            autoComplete="off"
            className={secret ? "pe-10 font-mono text-xs" : "font-mono text-xs"}
            data-1p-ignore={secret || undefined}
            data-bwignore={secret || undefined}
            data-lpignore={secret ? "true" : undefined}
            id={id}
            readOnly
            value={isMasked ? MASK : value}
          />
          {secret ? (
            <Button
              aria-label={t(
                isVisible ? "actions.hideNamed" : "actions.showNamed",
                { name: label },
              )}
              aria-pressed={isVisible}
              className="absolute end-0 top-0 h-full px-3 text-muted-foreground"
              onClick={() => setIsVisible((visible) => !visible)}
              size="icon"
              type="button"
              variant="ghost"
            >
              {isVisible ? (
                <EyeOffIcon aria-hidden className="size-4" />
              ) : (
                <EyeIcon aria-hidden className="size-4" />
              )}
            </Button>
          ) : null}
        </div>
        <Button
          aria-label={t("actions.copyNamed", { name: label })}
          onClick={() => handleCopy(value)}
          size="icon"
          type="button"
          variant="secondary"
        >
          <CopyIcon className="size-4" />
        </Button>
      </div>
    </div>
  )
}
