import type { ComponentProps } from "react"
import type { FieldPath, FieldValues } from "react-hook-form"
import { Textarea } from "../ui/textarea"
import { FormFieldWrapper } from "./field-wrapper"

type TextareaFieldProps<T extends FieldValues> = ComponentProps<"textarea"> & {
  name: FieldPath<T>
  label?: string
  description?: string
  descriptionType?: "inline" | "tooltip"
  descriptionPosition?: "above" | "below"
  hideMessage?: boolean
}

export function TextareaField<T extends FieldValues>(
  props: TextareaFieldProps<T>,
) {
  const {
    name,
    label,
    required,
    placeholder,
    description,
    descriptionType = "inline",
    descriptionPosition,
    hideMessage,
    className,
    ...rest
  } = props

  return (
    <FormFieldWrapper
      description={description}
      descriptionPosition={descriptionPosition}
      descriptionType={descriptionType}
      hideMessage={hideMessage}
      label={label}
      name={name}
      required={required}
    >
      {(field) => (
        <Textarea
          className={className}
          placeholder={placeholder}
          {...rest}
          {...field}
        />
      )}
    </FormFieldWrapper>
  )
}
