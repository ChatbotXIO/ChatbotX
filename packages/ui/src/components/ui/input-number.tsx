import { ChevronDown, ChevronUp } from "lucide-react"
import type { FocusEvent, KeyboardEvent, Ref } from "react"
import { forwardRef, useCallback, useEffect, useRef, useState } from "react"
import { NumericFormat, type NumericFormatProps } from "react-number-format"
import { useComposedRefs } from "../../lib/compose-refs"
import { Button } from "./button"
import { Input } from "./input"

export interface NumberInputProps
  extends Omit<
    NumericFormatProps,
    "value" | "onValueChange" | "getInputRef"
  > {
  stepper?: number
  thousandSeparator?: string
  placeholder?: string
  defaultValue?: number
  min?: number
  max?: number
  value?: number // Controlled value
  suffix?: string
  prefix?: string
  onValueChange?: (value: number | undefined) => void
  fixedDecimalScale?: boolean
  decimalScale?: number
  getInputRef?: ((el: HTMLInputElement | null) => void) | Ref<HTMLInputElement>
}

/** The digits after the decimal point of a number as written (`4.1` is 1). */
const decimalsOf = (n: number): number => String(n).split(".")[1]?.length ?? 0

/** `value + delta` without float noise (4.1 - 1 is 3.1, not 3.0999999999999996): never more decimals than either operand had. */
const addExactly = (value: number, delta: number): number =>
  Number(
    (value + delta).toFixed(Math.max(decimalsOf(value), decimalsOf(delta))),
  )

export const NumberInput = forwardRef<HTMLInputElement, NumberInputProps>(
  (
    {
      stepper,
      thousandSeparator,
      placeholder,
      defaultValue,
      min = Number.NEGATIVE_INFINITY,
      max = Number.POSITIVE_INFINITY,
      onValueChange,
      fixedDecimalScale = false,
      decimalScale = 0,
      suffix,
      prefix,
      value: controlledValue,
      onBlur,
      onKeyDown,
      getInputRef,
      ...props
    },
    ref,
  ) => {
    const inputRef = useRef<HTMLInputElement>(null)
    const handleInputRef = useCallback(
      (node: HTMLInputElement | null) => {
        inputRef.current = node

        if (typeof getInputRef === "function") {
          getInputRef(node)
          return
        }

        if (getInputRef) {
          getInputRef.current = node
        }
      },
      [getInputRef],
    )
    const composedRef = useComposedRefs(ref, handleInputRef)
    const [value, setValue] = useState<number | undefined>(
      controlledValue ?? defaultValue,
    )

    const clampValue = useCallback(
      (nextValue: number) => Math.min(Math.max(nextValue, min), max),
      [min, max],
    )

    const handleIncrement = useCallback(() => {
      const nextValue = clampValue(
        addExactly(value ?? 0, stepper ?? 1),
      )

      setValue(nextValue)
      onValueChange?.(nextValue)
    }, [clampValue, onValueChange, stepper, value])

    const handleDecrement = useCallback(() => {
      const nextValue = clampValue(
        addExactly(value ?? 0, -(stepper ?? 1)),
      )

      setValue(nextValue)
      onValueChange?.(nextValue)
    }, [clampValue, onValueChange, stepper, value])

    // On the input itself, not on window: a dialog popup (Base UI) stops
    // arrow keys from bubbling, so a window listener never saw them there.
    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
      onKeyDown?.(event)
      if (event.defaultPrevented) {
        return
      }
      if (event.key === "ArrowUp") {
        event.preventDefault()
        handleIncrement()
      } else if (event.key === "ArrowDown") {
        event.preventDefault()
        handleDecrement()
      }
    }

    useEffect(() => {
      if (controlledValue !== undefined) {
        setValue(controlledValue)
      }
    }, [controlledValue])

    const handleChange = (values: {
      value: string
      floatValue: number | undefined
    }) => {
      const newValue =
        values.floatValue === undefined ? undefined : values.floatValue
      setValue(newValue)
      if (onValueChange) {
        onValueChange(newValue)
      }
    }

    const handleBlur = (event: FocusEvent<HTMLInputElement>) => {
      if (value !== undefined) {
        const clampedValue = clampValue(value)

        if (clampedValue !== value) {
          setValue(clampedValue)
          if (inputRef.current) {
            inputRef.current.value = String(clampedValue)
          }
          onValueChange?.(clampedValue)
        }
      }

      onBlur?.(event)
    }

    return (
      <div className="flex items-center w-full">
        <NumericFormat
          value={value}
          onValueChange={handleChange}
          thousandSeparator={thousandSeparator}
          decimalScale={decimalScale}
          fixedDecimalScale={fixedDecimalScale}
          allowNegative={min < 0}
          valueIsNumericString
          max={max}
          min={min}
          suffix={suffix}
          prefix={prefix}
          customInput={Input}
          placeholder={placeholder}
          className="[appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none rounded-e-none relative"
          getInputRef={composedRef}
          {...props}
          onBlur={handleBlur}
          onKeyDown={handleKeyDown}
        />

        <div className="flex flex-col">
          <Button
            aria-label="Increase value"
            className="px-2 h-4.5 rounded-s-none rounded-ee-none border-input border-s-0 border-b-[0.5px] focus-visible:relative"
            variant="outline"
            type="button"
            onClick={handleIncrement}
            disabled={props.disabled || value === max}
          >
            <ChevronUp size={15} />
          </Button>
          <Button
            aria-label="Decrease value"
            className="px-2 h-4.5 rounded-s-none rounded-se-none border-input border-s-0 border-t-[0.5px] focus-visible:relative"
            variant="outline"
            type="button"
            onClick={handleDecrement}
            disabled={props.disabled || value === min}
          >
            <ChevronDown size={15} />
          </Button>
        </div>
      </div>
    )
  },
)
