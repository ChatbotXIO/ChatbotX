import type { ComponentProps } from "react"
import type { FieldPath, FieldValues } from "react-hook-form"
import { Input } from "../ui/input"
import { FormFieldWrapper } from "./field-wrapper"

type InputFieldProps<T extends FieldValues> = ComponentProps<"input"> & {
  name: FieldPath<T>
  label?: string
  description?: string
  descriptionType?: "inline" | "tooltip"
  descriptionPosition?: "above" | "below"
  formItemClassName?: string
  hideMessage?: boolean
}

export function InputField<T extends FieldValues>({
  name,
  label,
  required,
  description,
  descriptionType = "inline",
  descriptionPosition,
  formItemClassName,
  hideMessage,
  ...props
}: InputFieldProps<T>) {
  return (
    <FormFieldWrapper
      description={description}
      descriptionPosition={descriptionPosition}
      descriptionType={descriptionType}
      formItemClassName={formItemClassName}
      hideMessage={hideMessage}
      label={label}
      name={name}
      required={required}
    >
      {(field) => <Input {...props} {...field} value={field.value ?? ""} />}
    </FormFieldWrapper>
  )
}
