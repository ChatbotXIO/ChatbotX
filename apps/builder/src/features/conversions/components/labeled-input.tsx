"use client"

import { Input } from "@chatbotx.io/ui/components/ui/input"
import type { ComponentProps } from "react"
import { useId } from "react"

type LabeledInputProps = Omit<ComponentProps<typeof Input>, "id"> & {
  label: string
  /** A line under the field that says what to type or how it is used. */
  hint?: string
  /** Why the typed value is not accepted; replaces the hint and marks the field invalid. */
  error?: string
}

/** A text field with its visible label and optional hint, tied together for assistive technology. */
export function LabeledInput({
  label,
  hint,
  error,
  ...props
}: LabeledInputProps) {
  const id = useId()
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <label className="font-medium" htmlFor={id}>
        {label}
      </label>
      <Input
        aria-describedby={error || hint ? `${id}-hint` : undefined}
        aria-invalid={error ? true : undefined}
        id={id}
        {...props}
      />
      {error ? (
        <span
          className="text-destructive text-xs"
          id={`${id}-hint`}
          role="alert"
        >
          {error}
        </span>
      ) : null}
      {!error && hint ? (
        <span className="text-muted-foreground text-xs" id={`${id}-hint`}>
          {hint}
        </span>
      ) : null}
    </div>
  )
}
