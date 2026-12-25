"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Loader2Icon } from "lucide-react"
import { useId } from "react"
import { useManualTokenMessages } from "../../hooks/use-manual-token-messages"
import type { ManualTokenConnectConfig } from "../../lib/manual-token-connect"

type TokenFieldProps = {
  config: ManualTokenConnectConfig
  value: string
  onChange: (value: string) => void
  onVerify: () => void
  isVerifying: boolean
  /** Shown under the field, e.g. the reason the last verify failed. */
  error?: string | null
  hint?: string
}

/** The masked token input and its Verify button. The token never leaves this field except to the verify/save calls. */
export function TokenField({
  config,
  value,
  onChange,
  onVerify,
  isVerifying,
  error,
  hint,
}: TokenFieldProps) {
  const tm = useManualTokenMessages(config)
  const id = useId()
  const errorId = `${id}-error`

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault()
        onVerify()
      }}
    >
      <Label htmlFor={id}>{tm("token.label")}</Label>
      <div className="flex items-center gap-2">
        <Input
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error ? true : undefined}
          autoComplete="new-password"
          className="font-mono text-xs"
          disabled={isVerifying}
          id={id}
          name="accessToken"
          onChange={(event) => onChange(event.target.value)}
          placeholder={tm("token.placeholder")}
          spellCheck={false}
          type="password"
          value={value}
        />
        <Button
          disabled={isVerifying || value.trim().length === 0}
          size="sm"
          type="submit"
          variant="secondary"
        >
          {isVerifying ? <Loader2Icon className="animate-spin" /> : null}
          {tm("token.verify")}
        </Button>
      </div>
      {hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
      {error ? (
        <p className="text-destructive text-sm" id={errorId} role="alert">
          {error}
        </p>
      ) : null}
    </form>
  )
}
