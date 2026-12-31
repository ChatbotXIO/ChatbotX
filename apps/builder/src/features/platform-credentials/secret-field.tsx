"use client"

import { FormFieldWrapper } from "@chatbotx.io/ui/components/form/field-wrapper"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { useState } from "react"

const SECRET_MASK = "••••••••••••"

/**
 * A write-only secret input. The stored value never reaches the client, so the
 * mask is display-only: the form value stays empty (a blank submit keeps the
 * stored secret) and the mask disappears the moment the admin focuses the field
 * to type a new one, so asterisks can never be saved as the secret.
 */
export function SecretField({
  name,
  label,
  description,
  isSet,
  required = true,
}: {
  name: string
  label: string
  description?: string
  isSet: boolean
  required?: boolean
}) {
  const [isEditing, setIsEditing] = useState(false)

  return (
    <FormFieldWrapper
      description={description}
      label={label}
      name={name}
      required={required}
    >
      {(field) => {
        const typed = typeof field.value === "string" ? field.value : ""
        return (
          <Input
            autoComplete="new-password"
            onBlur={() => {
              field.onBlur()
              setIsEditing(typed.length > 0)
            }}
            onChange={(event) => field.onChange(event.target.value)}
            onFocus={() => setIsEditing(true)}
            type="password"
            value={isSet && !isEditing && typed === "" ? SECRET_MASK : typed}
          />
        )
      }}
    </FormFieldWrapper>
  )
}
