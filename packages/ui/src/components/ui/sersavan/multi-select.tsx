// Locally patched for RTL; reapply after refreshing from the upstream shadcn registry.

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@chatbotx.io/ui/components/ui/command"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@chatbotx.io/ui/components/ui/popover"
import { Separator } from "@chatbotx.io/ui/components/ui/separator"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { cva, type VariantProps } from "class-variance-authority"
import {
  CheckIcon,
  ChevronDown,
  WandSparkles,
  XCircle,
  XIcon,
} from "lucide-react"
import * as React from "react"

/**
 * Animation types and configurations
 */
export interface AnimationConfig {
  /** Badge animation type */
  badgeAnimation?: "bounce" | "pulse" | "wiggle" | "fade" | "slide" | "none"
  /** Popover animation type */
  popoverAnimation?: "scale" | "slide" | "fade" | "flip" | "none"
  /** Option hover animation type */
  optionHoverAnimation?: "highlight" | "scale" | "glow" | "none"
  /** Animation duration in seconds */
  duration?: number
  /** Animation delay in seconds */
  delay?: number
}

/**
 * Variants for the multi-select component to handle different styles.
 * Uses class-variance-authority (cva) to define different styles based on "variant" prop.
 */
const multiSelectVariants = cva("m-1 transition-all duration-300 ease-in-out", {
  variants: {
    variant: {
      default: "border-foreground/10 bg-card text-foreground hover:bg-card/80",
      secondary:
        "border-foreground/10 bg-secondary text-secondary-foreground hover:bg-secondary/80",
      destructive:
        "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive/80",
      inverted: "inverted",
    },
    badgeAnimation: {
      bounce: "hover:-translate-y-1 hover:scale-110",
      pulse: "hover:animate-pulse",
      wiggle: "hover:animate-wiggle",
      fade: "hover:opacity-80",
      slide: "hover:translate-x-1",
      none: "",
    },
  },
  defaultVariants: {
    variant: "default",
    badgeAnimation: "bounce",
  },
})

/**
 * Option interface for MultiSelect component
 */
export interface MultiSelectOption {
  /** The text to display for the option. */
  label: string
  /** The unique value associated with the option. */
  value: string
  /** Optional icon component to display alongside the option. */
  icon?: React.ComponentType<{ className?: string }>
  /** Whether this option is disabled */
  disabled?: boolean
  /** Optional secondary label for richer pickers. */
  description?: string
  /** Public image URL displayed alongside the option. */
  thumbnailUrl?: string
  /** Public destination rendered as an external link. */
  href?: string
  /** Optional semantic channel identifier for a feature-owned option renderer. */
  channel?: string
  /** Extra text the search box also matches (e.g. a page or channel name). */
  keywords?: string[]
  /** Custom styling for the option */
  style?: {
    /** Custom badge color */
    badgeColor?: string
    /** Custom icon color */
    iconColor?: string
    /** Gradient background for badge */
    gradient?: string
  }
}

/** Whether the search text matches an option's label, value or keywords. */
const optionMatchesSearch = (
  option: MultiSelectOption,
  search: string,
): boolean => {
  const needle = search.toLowerCase()
  return (
    option.label.toLowerCase().includes(needle) ||
    option.value.toLowerCase().includes(needle) ||
    (option.keywords?.some((keyword) => keyword.toLowerCase().includes(needle)) ??
      false)
  )
}

/**
 * Group interface for organizing options
 */
interface MultiSelectGroup {
  /** Group heading */
  heading: string
  /** Options in this group */
  options: MultiSelectOption[]
}

/**
 * Visible and screen-reader strings of the component. Every field is optional
 * so existing callers keep the English defaults; pass translated strings to
 * localize a picker.
 */
export interface MultiSelectLabels {
  searchPlaceholder?: string
  searchAriaLabel?: string
  empty?: string
  clear?: string
  close?: string
  optionsAriaLabel?: string
  /** Text of the "select all" row; receives the number of options. */
  selectAll?: (optionCount: number) => string
  clearAllAriaLabel?: (selectedCount: number) => string
  removeAriaLabel?: (optionLabel: string) => string
  /** Text of the chip that stands for the selections beyond the visible ones. */
  moreSelected?: (hiddenCount: number) => string
}

const DEFAULT_LABELS: Required<MultiSelectLabels> = {
  searchPlaceholder: "Search options...",
  searchAriaLabel: "Search through available options",
  empty: "No results found.",
  clear: "Clear",
  close: "Close",
  optionsAriaLabel: "Available options",
  selectAll: (optionCount) =>
    `(Select All${optionCount > 20 ? ` - ${optionCount} options` : ""})`,
  clearAllAriaLabel: (selectedCount) =>
    `Clear all ${selectedCount} selected options`,
  removeAriaLabel: (optionLabel) => `Remove ${optionLabel} from selection`,
  moreSelected: (hiddenCount) => `+ ${hiddenCount} more`,
}

const MultiSelectLabelsContext = React.createContext<MultiSelectLabels>({})

/**
 * App-wide wording for every MultiSelect (packages/ui has no i18n of its own);
 * a `labels` prop still overrides it per field.
 */
export const MultiSelectLabelsProvider = MultiSelectLabelsContext.Provider

/**
 * Props for MultiSelect component
 */
export interface MultiSelectProps
  extends Omit<
      React.ButtonHTMLAttributes<HTMLButtonElement>,
      "animationConfig"
    >,
    VariantProps<typeof multiSelectVariants> {
  /**
   * An array of option objects or groups to be displayed in the multi-select component.
   */
  options: MultiSelectOption[] | MultiSelectGroup[]
  /**
   * Callback function triggered when the selected values change.
   * Receives an array of the new selected values.
   */
  onValueChange: (value: string[]) => void

  /** The default selected values when the component mounts. */
  defaultValue?: string[]

  /**
   * Placeholder text to be displayed when no values are selected.
   * Optional, defaults to "Select options".
   */
  placeholder?: string

  /**
   * Animation duration in seconds for the visual effects (e.g., bouncing badges).
   * Optional, defaults to 0 (no animation).
   */
  animation?: number

  /**
   * Advanced animation configuration for different component parts.
   * Optional, allows fine-tuning of various animation effects.
   */
  animationConfig?: AnimationConfig

  /**
   * Maximum number of items to display. Extra selected items will be summarized.
   * Optional, defaults to 3.
   */
  maxCount?: number

  /**
   * The modality of the popover. When set to true, interaction with outside elements
   * will be disabled and only popover content will be visible to screen readers.
   * Optional, defaults to false.
   */
  modalPopover?: boolean

  /**
   * If true, renders the multi-select component as a child of another component.
   * Optional, defaults to false.
   */
  asChild?: boolean

  /**
   * Additional class names to apply custom styles to the multi-select component.
   * Optional, can be used to add custom styles.
   */
  className?: string

  /**
   * If true, disables the select all functionality.
   * Optional, defaults to false.
   */
  hideSelectAll?: boolean

  /**
   * If true, shows search functionality in the popover.
   * If false, hides the search input completely.
   * Optional, defaults to true.
   */
  searchable?: boolean

  /**
   * Custom empty state message when no options match search.
   * Optional, defaults to "No results found."
   */
  emptyIndicator?: React.ReactNode

  /**
   * If true, allows the component to grow and shrink with its content.
   * If false, uses fixed width behavior.
   * Optional, defaults to false.
   */
  autoSize?: boolean

  /**
   * If true, shows badges in a single line with horizontal scroll.
   * If false, badges wrap to multiple lines.
   * Optional, defaults to false.
   */
  singleLine?: boolean

  /**
   * Custom CSS class for the popover content.
   * Optional, can be used to customize popover appearance.
   */
  popoverClassName?: string

  /**
   * If true, disables the component completely.
   * Optional, defaults to false.
   */
  disabled?: boolean

  /**
   * Responsive configuration for different screen sizes.
   * Allows customizing maxCount and other properties based on viewport.
   * Can be boolean true for default responsive behavior or an object for custom configuration.
   */
  responsive?:
    | boolean
    | {
        /** Configuration for mobile devices (< 640px) */
        mobile?: {
          maxCount?: number
          hideIcons?: boolean
          compactMode?: boolean
        }
        /** Configuration for tablet devices (640px - 1024px) */
        tablet?: {
          maxCount?: number
          hideIcons?: boolean
          compactMode?: boolean
        }
        /** Configuration for desktop devices (> 1024px) */
        desktop?: {
          maxCount?: number
          hideIcons?: boolean
          compactMode?: boolean
        }
      }

  /**
   * Minimum width for the component.
   * Optional, defaults to auto-sizing based on content.
   * When set, component will not shrink below this width.
   */
  minWidth?: string

  /**
   * Maximum width for the component.
   * Optional, defaults to 100% of container.
   * Component will not exceed container boundaries.
   */
  maxWidth?: string

  /**
   * If true, automatically removes duplicate options based on their value.
   * Optional, defaults to false (shows warning in dev mode instead).
   */
  deduplicateOptions?: boolean

  /**
   * If true, the component will reset its internal state when defaultValue changes.
   * Useful for React Hook Form integration and form reset functionality.
   * Optional, defaults to true.
   */
  resetOnDefaultValueChange?: boolean

  /**
   * If true, automatically closes the popover after selecting an option.
   * Useful for single-selection-like behavior or mobile UX.
   * Optional, defaults to false.
   */
  closeOnSelect?: boolean

  /** Renders supplemental content in an option row without changing its accessible label. */
  renderOption?: (option: MultiSelectOption) => React.ReactNode

  /** Receives the current search text so callers can load options from a server. */
  onSearchValueChange?: (value: string) => void

  /** Lets a server-backed picker own filtering instead of filtering the current page locally. */
  serverSearch?: boolean

  /** Called when the option list reaches its scroll boundary. */
  onReachEnd?: () => void

  /** Optional feature-owned loading or error content rendered below options. */
  statusIndicator?: React.ReactNode

  /** Translated strings; omitted fields fall back to the English defaults. */
  labels?: MultiSelectLabels

  /**
   * Shown on the trigger instead of one chip per option while every option is
   * selected (e.g. "All inboxes"), so a full selection reads as one label.
   */
  allSelectedLabel?: string
}

/**
 * Imperative methods exposed through ref
 */
export interface MultiSelectRef {
  /**
   * Programmatically reset the component to its default value
   */
  reset: () => void
  /**
   * Get current selected values
   */
  getSelectedValues: () => string[]
  /**
   * Set selected values programmatically
   */
  setSelectedValues: (values: string[]) => void
  /**
   * Clear all selected values
   */
  clear: () => void
  /**
   * Focus the component
   */
  focus: () => void
}

export const MultiSelect = React.forwardRef<MultiSelectRef, MultiSelectProps>(
  (
    {
      options,
      onValueChange,
      variant,
      defaultValue = [],
      placeholder = "Select options",
      labels: labelOverrides,
      allSelectedLabel,
      animation = 0,
      animationConfig,
      maxCount = 3,
      modalPopover = false,
      asChild = false,
      className,
      hideSelectAll = false,
      searchable = true,
      emptyIndicator,
      autoSize = false,
      singleLine = false,
      popoverClassName,
      disabled = false,
      responsive,
      minWidth,
      maxWidth,
      deduplicateOptions = false,
      resetOnDefaultValueChange = true,
      closeOnSelect = false,
      renderOption,
      onSearchValueChange,
      serverSearch = false,
      onReachEnd,
      statusIndicator,
      ...props
    },
    ref,
  ) => {
    const [selectedValues, setSelectedValues] =
      React.useState<string[]>(defaultValue)
    const [isPopoverOpen, setIsPopoverOpen] = React.useState(false)
    const [isAnimating, setIsAnimating] = React.useState(false)
    const [searchValue, setSearchValue] = React.useState("")
    const appLabels = React.useContext(MultiSelectLabelsContext)
    const labels = { ...DEFAULT_LABELS, ...appLabels, ...labelOverrides }

    const [politeMessage, setPoliteMessage] = React.useState("")
    const [assertiveMessage, setAssertiveMessage] = React.useState("")
    const prevSelectedCount = React.useRef(selectedValues.length)
    const prevIsOpen = React.useRef(isPopoverOpen)
    const prevSearchValue = React.useRef(searchValue)

    const announce = React.useCallback(
      (message: string, priority: "polite" | "assertive" = "polite") => {
        if (priority === "assertive") {
          setAssertiveMessage(message)
          setTimeout(() => setAssertiveMessage(""), 100)
        } else {
          setPoliteMessage(message)
          setTimeout(() => setPoliteMessage(""), 100)
        }
      },
      [],
    )

    const multiSelectId = React.useId()
    const listboxId = `${multiSelectId}-listbox`
    const triggerDescriptionId = `${multiSelectId}-description`
    const selectedCountId = `${multiSelectId}-count`

    const prevDefaultValueRef = React.useRef<string[]>(defaultValue)

    const isGroupedOptions = React.useCallback(
      (
        opts: MultiSelectOption[] | MultiSelectGroup[],
      ): opts is MultiSelectGroup[] => {
        return opts.length > 0 && "heading" in opts[0]
      },
      [],
    )

    const arraysEqual = React.useCallback(
      (a: string[], b: string[]): boolean => {
        if (a.length !== b.length) return false
        const sortedA = [...a].sort()
        const sortedB = [...b].sort()
        return sortedA.every((val, index) => val === sortedB[index])
      },
      [],
    )

    const resetToDefault = React.useCallback(() => {
      setSelectedValues(defaultValue)
      setIsPopoverOpen(false)
      setSearchValue("")
      onSearchValueChange?.("")
      onValueChange(defaultValue)
    }, [defaultValue, onSearchValueChange, onValueChange])

    const buttonRef = React.useRef<HTMLButtonElement>(null)

    React.useImperativeHandle(
      ref,
      () => ({
        reset: resetToDefault,
        getSelectedValues: () => selectedValues,
        setSelectedValues: (values: string[]) => {
          setSelectedValues(values)
          onValueChange(values)
        },
        clear: () => {
          setSelectedValues([])
          onValueChange([])
        },
        focus: () => {
          if (buttonRef.current) {
            buttonRef.current.focus()
            const originalOutline = buttonRef.current.style.outline
            const originalOutlineOffset = buttonRef.current.style.outlineOffset
            buttonRef.current.style.outline = "2px solid hsl(var(--ring))"
            buttonRef.current.style.outlineOffset = "2px"
            setTimeout(() => {
              if (buttonRef.current) {
                buttonRef.current.style.outline = originalOutline
                buttonRef.current.style.outlineOffset = originalOutlineOffset
              }
            }, 1000)
          }
        },
      }),
      [resetToDefault, selectedValues, onValueChange],
    )

    const [screenSize, setScreenSize] = React.useState<
      "mobile" | "tablet" | "desktop"
    >("desktop")

    React.useEffect(() => {
      if (typeof window === "undefined") return
      const handleResize = () => {
        const width = window.innerWidth
        if (width < 640) {
          setScreenSize("mobile")
        } else if (width < 1024) {
          setScreenSize("tablet")
        } else {
          setScreenSize("desktop")
        }
      }
      handleResize()
      window.addEventListener("resize", handleResize)
      return () => {
        if (typeof window !== "undefined") {
          window.removeEventListener("resize", handleResize)
        }
      }
    }, [])

    const getResponsiveSettings = () => {
      if (!responsive) {
        return {
          maxCount,
          hideIcons: false,
          compactMode: false,
        }
      }
      if (responsive === true) {
        const defaultResponsive = {
          mobile: { maxCount: 2, hideIcons: false, compactMode: true },
          tablet: { maxCount: 4, hideIcons: false, compactMode: false },
          desktop: { maxCount: 6, hideIcons: false, compactMode: false },
        }
        const currentSettings = defaultResponsive[screenSize]
        return {
          maxCount: currentSettings?.maxCount ?? maxCount,
          hideIcons: currentSettings?.hideIcons ?? false,
          compactMode: currentSettings?.compactMode ?? false,
        }
      }
      const currentSettings = responsive[screenSize]
      return {
        maxCount: currentSettings?.maxCount ?? maxCount,
        hideIcons: currentSettings?.hideIcons ?? false,
        compactMode: currentSettings?.compactMode ?? false,
      }
    }

    const responsiveSettings = getResponsiveSettings()

    const getBadgeAnimationClass = () => {
      if (animationConfig?.badgeAnimation) {
        switch (animationConfig.badgeAnimation) {
          case "bounce":
            return isAnimating
              ? "animate-bounce"
              : "hover:-translate-y-1 hover:scale-110"
          case "pulse":
            return "hover:animate-pulse"
          case "wiggle":
            return "hover:animate-wiggle"
          case "fade":
            return "hover:opacity-80"
          case "slide":
            return "hover:translate-x-1"
          case "none":
            return ""
          default:
            return ""
        }
      }
      return isAnimating ? "animate-bounce" : ""
    }

    const getPopoverAnimationClass = () => {
      if (animationConfig?.popoverAnimation) {
        switch (animationConfig.popoverAnimation) {
          case "scale":
            return "animate-scaleIn"
          case "slide":
            return "animate-slideInDown"
          case "fade":
            return "animate-fadeIn"
          case "flip":
            return "animate-flipIn"
          case "none":
            return ""
          default:
            return ""
        }
      }
      return ""
    }

    const getAllOptions = React.useCallback((): MultiSelectOption[] => {
      if (options.length === 0) return []
      let allOptions: MultiSelectOption[]
      if (isGroupedOptions(options)) {
        allOptions = options.flatMap((group) => group.options)
      } else {
        allOptions = options
      }
      const valueSet = new Set<string>()
      const duplicates: string[] = []
      const uniqueOptions: MultiSelectOption[] = []
      allOptions.forEach((option) => {
        if (valueSet.has(option.value)) {
          duplicates.push(option.value)
          if (!deduplicateOptions) {
            uniqueOptions.push(option)
          }
        } else {
          valueSet.add(option.value)
          uniqueOptions.push(option)
        }
      })
      if (process.env.NODE_ENV === "development" && duplicates.length > 0) {
        const action = deduplicateOptions ? "automatically removed" : "detected"
        console.warn(
          `MultiSelect: Duplicate option values ${action}: ${duplicates.join(
            ", ",
          )}. ` +
            `${
              deduplicateOptions
                ? "Duplicates have been removed automatically."
                : "This may cause unexpected behavior. Consider setting 'deduplicateOptions={true}' or ensure all option values are unique."
            }`,
        )
      }
      return deduplicateOptions ? uniqueOptions : allOptions
    }, [options, deduplicateOptions, isGroupedOptions])

    const getOptionByValue = React.useCallback(
      (value: string): MultiSelectOption | undefined => {
        const option = getAllOptions().find((option) => option.value === value)
        if (!option && process.env.NODE_ENV === "development") {
          console.warn(
            `MultiSelect: Option with value "${value}" not found in options list`,
          )
        }
        return option
      },
      [getAllOptions],
    )

    const filteredOptions = React.useMemo(() => {
      if (serverSearch || !(searchable && searchValue)) return options
      if (options.length === 0) return []
      if (isGroupedOptions(options)) {
        return options
          .map((group) => ({
            ...group,
            options: group.options.filter((option) =>
              optionMatchesSearch(option, searchValue),
            ),
          }))
          .filter((group) => group.options.length > 0)
      }
      return options.filter((option) =>
        optionMatchesSearch(option, searchValue),
      )
    }, [options, searchValue, searchable, isGroupedOptions])

    const handleInputKeyDown = (
      event: React.KeyboardEvent<HTMLInputElement>,
    ) => {
      if (event.key === "Enter") {
        setIsPopoverOpen(true)
      } else if (event.key === "Backspace" && !event.currentTarget.value) {
        const newSelectedValues = [...selectedValues]
        newSelectedValues.pop()
        setSelectedValues(newSelectedValues)
        onValueChange(newSelectedValues)
      }
    }

    const handleSearchValueChange = (value: string) => {
      setSearchValue(value)
      onSearchValueChange?.(value)
    }

    const handleOptionListScroll = (
      event: React.UIEvent<HTMLDivElement>,
    ) => {
      const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
      if (scrollHeight - scrollTop - clientHeight <= 24) {
        onReachEnd?.()
      }
    }

    const toggleOption = (optionValue: string) => {
      if (disabled) return
      const option = getOptionByValue(optionValue)
      if (option?.disabled) return
      const newSelectedValues = selectedValues.includes(optionValue)
        ? selectedValues.filter((value) => value !== optionValue)
        : [...selectedValues, optionValue]
      setSelectedValues(newSelectedValues)
      onValueChange(newSelectedValues)
      if (closeOnSelect) {
        setIsPopoverOpen(false)
      }
    }

    const handleClear = () => {
      if (disabled) return
      setSelectedValues([])
      onValueChange([])
    }

    const handleTogglePopover = () => {
      if (disabled) return
      setIsPopoverOpen((prev) => !prev)
    }

    const clearExtraOptions = () => {
      if (disabled) return
      const newSelectedValues = selectedValues.slice(
        0,
        responsiveSettings.maxCount,
      )
      setSelectedValues(newSelectedValues)
      onValueChange(newSelectedValues)
    }

    const enabledOptionCount = getAllOptions().filter(
      (option) => !option.disabled,
    ).length
    const isSelectAllChecked =
      enabledOptionCount > 0 && selectedValues.length === enabledOptionCount
    const showAllSelectedLabel = Boolean(allSelectedLabel) && isSelectAllChecked

    const toggleAll = () => {
      if (disabled) return
      const allOptions = getAllOptions().filter((option) => !option.disabled)
      if (selectedValues.length === allOptions.length) {
        handleClear()
      } else {
        const allValues = allOptions.map((option) => option.value)
        setSelectedValues(allValues)
        onValueChange(allValues)
      }

      if (closeOnSelect) {
        setIsPopoverOpen(false)
      }
    }

    React.useEffect(() => {
      if (!resetOnDefaultValueChange) return
      const prevDefaultValue = prevDefaultValueRef.current
      if (!arraysEqual(prevDefaultValue, defaultValue)) {
        if (!arraysEqual(selectedValues, defaultValue)) {
          setSelectedValues(defaultValue)
        }
        prevDefaultValueRef.current = [...defaultValue]
      }
    }, [defaultValue, selectedValues, arraysEqual, resetOnDefaultValueChange])

    const getWidthConstraints = () => {
      const defaultMinWidth = screenSize === "mobile" ? "0px" : "200px"
      const effectiveMinWidth = minWidth || defaultMinWidth
      const effectiveMaxWidth = maxWidth || "100%"
      return {
        minWidth: effectiveMinWidth,
        maxWidth: effectiveMaxWidth,
        width: autoSize ? "auto" : "100%",
      }
    }

    const widthConstraints = getWidthConstraints()

    React.useEffect(() => {
      if (!isPopoverOpen) {
        setSearchValue("")
        onSearchValueChange?.("")
      }
    }, [isPopoverOpen, onSearchValueChange])

    React.useEffect(() => {
      const selectedCount = selectedValues.length
      const allOptions = getAllOptions()
      const totalOptions = allOptions.filter((opt) => !opt.disabled).length
      if (selectedCount !== prevSelectedCount.current) {
        const diff = selectedCount - prevSelectedCount.current
        if (diff > 0) {
          const addedItems = selectedValues.slice(-diff)
          const addedLabels = addedItems
            .map(
              (value) => allOptions.find((opt) => opt.value === value)?.label,
            )
            .filter(Boolean)

          if (addedLabels.length === 1) {
            announce(
              `${addedLabels[0]} selected. ${selectedCount} of ${totalOptions} options selected.`,
            )
          } else {
            announce(
              `${addedLabels.length} options selected. ${selectedCount} of ${totalOptions} total selected.`,
            )
          }
        } else if (diff < 0) {
          announce(
            `Option removed. ${selectedCount} of ${totalOptions} options selected.`,
          )
        }
        prevSelectedCount.current = selectedCount
      }

      if (isPopoverOpen !== prevIsOpen.current) {
        if (isPopoverOpen) {
          announce(
            `Dropdown opened. ${totalOptions} options available. Use arrow keys to navigate.`,
          )
        } else {
          announce("Dropdown closed.")
        }
        prevIsOpen.current = isPopoverOpen
      }

      if (
        searchValue !== prevSearchValue.current &&
        searchValue !== undefined
      ) {
        if (searchValue && isPopoverOpen) {
          const filteredCount = allOptions.filter((opt) =>
            optionMatchesSearch(opt, searchValue),
          ).length

          announce(
            `${filteredCount} option${
              filteredCount === 1 ? "" : "s"
            } found for "${searchValue}"`,
          )
        }
        prevSearchValue.current = searchValue
      }
    }, [selectedValues, isPopoverOpen, searchValue, announce, getAllOptions])

    return (
      <>
        <div className="sr-only">
          <div aria-atomic="true" aria-live="polite" role="status">
            {politeMessage}
          </div>
          <div aria-atomic="true" aria-live="assertive" role="alert">
            {assertiveMessage}
          </div>
        </div>

        <Popover
          modal={modalPopover}
          onOpenChange={setIsPopoverOpen}
          open={isPopoverOpen}
        >
          <div className="sr-only" id={triggerDescriptionId}>
            Multi-select dropdown. Use arrow keys to navigate, Enter to select,
            and Escape to close.
          </div>
          <div aria-live="polite" className="sr-only" id={selectedCountId}>
            {selectedValues.length === 0
              ? "No options selected"
              : `${selectedValues.length} option${
                  selectedValues.length === 1 ? "" : "s"
                } selected: ${selectedValues
                  .map((value) => getOptionByValue(value)?.label)
                  .filter(Boolean)
                  .join(", ")}`}
          </div>

          <PopoverTrigger
            render={
              <Button
                ref={buttonRef}
                {...props}
                aria-controls={isPopoverOpen ? listboxId : undefined}
                aria-describedby={[
                  triggerDescriptionId,
                  selectedCountId,
                  props["aria-describedby"],
                ]
                  .filter(Boolean)
                  .join(" ")}
                aria-expanded={isPopoverOpen}
                aria-haspopup="listbox"
                aria-label={
                  props["aria-label"] ??
                  `Multi-select: ${selectedValues.length} of ${
                    getAllOptions().length
                  } options selected. ${placeholder}`
                }
                className={cn(
                  "flex h-auto min-h-9 items-center justify-between rounded-md border bg-inherit p-1 hover:bg-inherit [&_svg]:pointer-events-auto",
                  autoSize ? "w-auto" : "w-full",
                  responsiveSettings.compactMode && "min-h-8 text-sm",
                  screenSize === "mobile" && "min-h-12 text-base",
                  disabled && "cursor-not-allowed opacity-50",
                  className,
                )}
                disabled={disabled}
                onClick={handleTogglePopover}
                role="combobox"
                style={{
                  ...widthConstraints,
                  maxWidth: `min(${widthConstraints.maxWidth}, 100%)`,
                }}
              >
                {selectedValues.length > 0 && !showAllSelectedLabel ? (
                  <div className="flex w-full items-center justify-between">
                    <div
                      className={cn(
                        "flex items-center gap-1",
                        singleLine
                          ? "multiselect-singleline-scroll overflow-x-auto"
                          : "flex-wrap",
                        responsiveSettings.compactMode && "gap-0.5",
                      )}
                      style={
                        singleLine
                          ? {
                              paddingBottom: "4px",
                            }
                          : {}
                      }
                    >
                      {selectedValues
                        .slice(0, responsiveSettings.maxCount)
                        .map((value) => {
                          const option = getOptionByValue(value)
                          const IconComponent = option?.icon
                          const customStyle = option?.style
                          if (!option) {
                            return null
                          }
                          const badgeStyle: React.CSSProperties = {
                            animationDuration: `${animation}s`,
                            ...(customStyle?.badgeColor && {
                              backgroundColor: customStyle.badgeColor,
                            }),
                            ...(customStyle?.gradient && {
                              background: customStyle.gradient,
                              color: "white",
                            }),
                          }
                          return (
                            <Badge
                              className={cn(
                                getBadgeAnimationClass(),
                                multiSelectVariants({ variant }),
                                customStyle?.gradient &&
                                  "border-transparent text-white",
                                responsiveSettings.compactMode &&
                                  "px-1.5 py-0.5 text-xs",
                                screenSize === "mobile" &&
                                  "max-w-[120px] truncate",
                                singleLine && "flex-shrink-0 whitespace-nowrap",
                                "[&>svg]:pointer-events-auto",
                              )}
                              key={value}
                              style={{
                                ...badgeStyle,
                                animationDuration: `${
                                  animationConfig?.duration || animation
                                }s`,
                                animationDelay: `${animationConfig?.delay || 0}s`,
                              }}
                            >
                              {IconComponent && !responsiveSettings.hideIcons && (
                                <IconComponent
                                  className={cn(
                                    "me-2 h-4 w-4",
                                    responsiveSettings.compactMode &&
                                      "me-1 h-3 w-3",
                                    customStyle?.iconColor && "text-current",
                                  )}
                                  {...(customStyle?.iconColor && {
                                    style: { color: customStyle.iconColor },
                                  })}
                                />
                              )}
                              <span
                                className={cn(
                                  screenSize === "mobile" && "truncate",
                                )}
                              >
                                {option.label}
                              </span>
                              <div
                                aria-label={labels.removeAriaLabel(option.label)}
                                className="-m-0.5 ms-2 h-4 w-4 cursor-pointer rounded-sm p-0.5 hover:bg-white/20 focus:outline-none focus:ring-1 focus:ring-white/50"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  toggleOption(value)
                                }}
                                onKeyDown={(event) => {
                                  if (
                                    event.key === "Enter" ||
                                    event.key === " "
                                  ) {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    toggleOption(value)
                                  }
                                }}
                                role="button"
                                tabIndex={0}
                              >
                                {/* `size-*`, not `h-* w-*`: the trigger button sizes every other svg to 16 px, which pushed this one off centre. */}
                                <XCircle
                                  className={cn(
                                    "size-3",
                                    responsiveSettings.compactMode &&
                                      "size-2.5",
                                  )}
                                />
                              </div>
                            </Badge>
                          )
                        })
                        .filter(Boolean)}
                      {selectedValues.length > responsiveSettings.maxCount && (
                        <Badge
                          className={cn(
                            "border-foreground/1 bg-transparent text-foreground hover:bg-transparent",
                            getBadgeAnimationClass(),
                            multiSelectVariants({ variant }),
                            responsiveSettings.compactMode &&
                              "px-1.5 py-0.5 text-xs",
                            singleLine && "flex-shrink-0 whitespace-nowrap",
                            "[&>svg]:pointer-events-auto",
                          )}
                          style={{
                            animationDuration: `${
                              animationConfig?.duration || animation
                            }s`,
                            animationDelay: `${animationConfig?.delay || 0}s`,
                          }}
                        >
                          {labels.moreSelected(
                            selectedValues.length - responsiveSettings.maxCount,
                          )}
                          <XCircle
                            className={cn(
                              "ms-2 h-4 w-4 cursor-pointer",
                              responsiveSettings.compactMode && "ms-1 h-3 w-3",
                            )}
                            onClick={(event) => {
                              event.stopPropagation()
                              clearExtraOptions()
                            }}
                          />
                        </Badge>
                      )}
                    </div>
                    <div className="flex items-center justify-between">
                      <div
                        aria-label={labels.clearAllAriaLabel(selectedValues.length)}
                        className="mx-2 flex h-4 w-4 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-1"
                        onClick={(event) => {
                          event.stopPropagation()
                          handleClear()
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault()
                            event.stopPropagation()
                            handleClear()
                          }
                        }}
                        role="button"
                        tabIndex={0}
                      >
                        <XIcon className="h-4 w-4" />
                      </div>
                      <Separator
                        className="flex h-full min-h-6"
                        orientation="vertical"
                      />
                      <ChevronDown
                        aria-hidden="true"
                        className="mx-2 h-4 cursor-pointer text-muted-foreground"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="mx-auto flex w-full items-center justify-between">
                    <span
                      className={cn(
                        "mx-3 text-sm",
                        showAllSelectedLabel
                          ? "text-foreground"
                          : "text-muted-foreground",
                      )}
                    >
                      {showAllSelectedLabel ? allSelectedLabel : placeholder}
                    </span>
                    <ChevronDown className="mx-2 h-4 cursor-pointer text-muted-foreground" />
                  </div>
                )}
              </Button>
            }
          />
          <PopoverContent
            align="start"
            aria-label={labels.optionsAriaLabel}
            aria-multiselectable="true"
            className={cn(
              "w-auto p-0",
              getPopoverAnimationClass(),
              screenSize === "mobile" && "w-[85vw] max-w-[280px]",
              screenSize === "tablet" && "w-[70vw] max-w-md",
              screenSize === "desktop" && "min-w-[300px]",
              popoverClassName,
            )}
            id={listboxId}
            role="listbox"
            style={{
              animationDuration: `${animationConfig?.duration || animation}s`,
              animationDelay: `${animationConfig?.delay || 0}s`,
              maxWidth: `min(${widthConstraints.maxWidth}, 85vw)`,
              maxHeight: screenSize === "mobile" ? "70vh" : "60vh",
              touchAction: "manipulation",
            }}
          >
            <Command shouldFilter={!serverSearch}>
              {searchable && (
                <CommandInput
                  aria-describedby={`${multiSelectId}-search-help`}
                  aria-label={labels.searchAriaLabel}
                  onKeyDown={handleInputKeyDown}
                  onValueChange={handleSearchValueChange}
                  placeholder={labels.searchPlaceholder}
                  value={searchValue}
                />
              )}
              {searchable && (
                <div className="sr-only" id={`${multiSelectId}-search-help`}>
                  Type to filter options. Use arrow keys to navigate results.
                </div>
              )}
              <CommandList
                className={cn(
                  "multiselect-scrollbar max-h-[40vh] overflow-y-auto",
                  screenSize === "mobile" && "max-h-[50vh]",
                  "overscroll-behavior-y-contain",
                )}
                onScroll={handleOptionListScroll}
              >
                <CommandEmpty>
                  {emptyIndicator || labels.empty}
                </CommandEmpty>{" "}
                {!(hideSelectAll || searchValue) && (
                  <CommandGroup>
                    <CommandItem
                      aria-label={`Select all ${
                        getAllOptions().length
                      } options`}
                      aria-selected={isSelectAllChecked}
                      className="cursor-pointer"
                      key="all"
                      onSelect={toggleAll}
                      role="option"
                    >
                      <div
                        aria-hidden="true"
                        className={cn(
                          "me-2 flex h-4 w-4 items-center justify-center rounded-sm border border-primary",
                          isSelectAllChecked
                            ? "bg-primary text-primary-foreground"
                            : "opacity-50 [&_svg]:invisible",
                        )}
                      >
                        <CheckIcon className="h-4 w-4" />
                      </div>
                      <span>{labels.selectAll(getAllOptions().length)}</span>
                    </CommandItem>
                  </CommandGroup>
                )}
                {isGroupedOptions(filteredOptions) ? (
                  filteredOptions.map((group) => (
                    <CommandGroup heading={group.heading} key={group.heading}>
                      {group.options.map((option) => {
                        const isSelected = selectedValues.includes(option.value)
                        return (
                          <CommandItem
                            aria-disabled={option.disabled}
                            aria-label={`${option.label}${
                              isSelected ? ", selected" : ", not selected"
                            }${option.disabled ? ", disabled" : ""}`}
                            aria-selected={isSelected}
                            className={cn(
                              "cursor-pointer",
                              option.disabled &&
                                "cursor-not-allowed opacity-50",
                            )}
                            disabled={option.disabled}
                            key={option.value}
                            keywords={option.keywords}
                            onSelect={() => toggleOption(option.value)}
                            role="option"
                          >
                            <div
                              aria-hidden="true"
                              className={cn(
                                "me-2 flex h-4 w-4 items-center justify-center rounded-sm border border-primary",
                                isSelected
                                  ? "bg-primary text-primary-foreground"
                                  : "opacity-50 [&_svg]:invisible",
                              )}
                            >
                              <CheckIcon className="h-4 w-4" />
                            </div>
                            {option.icon && (
                              <option.icon
                                aria-hidden="true"
                                className="me-2 h-4 w-4 text-muted-foreground"
                              />
                            )}
                            {option.thumbnailUrl ? (
                              <img
                                alt=""
                                className="me-2 h-8 w-8 rounded-sm object-cover"
                                src={option.thumbnailUrl}
                              />
                            ) : null}
                            <span className="min-w-0 flex-1">
                              <span className="block truncate">{option.label}</span>
                              {option.description ? (
                                <span className="block truncate text-muted-foreground text-xs">
                                  {option.description}
                                </span>
                              ) : null}
                            </span>
                            {renderOption?.(option)}
                          </CommandItem>
                        )
                      })}
                    </CommandGroup>
                  ))
                ) : (
                  <CommandGroup>
                    {filteredOptions.map((option) => {
                      const isSelected = selectedValues.includes(option.value)
                      return (
                        <CommandItem
                          aria-disabled={option.disabled}
                          aria-label={`${option.label}${
                            isSelected ? ", selected" : ", not selected"
                          }${option.disabled ? ", disabled" : ""}`}
                          aria-selected={isSelected}
                          className={cn(
                            "cursor-pointer",
                            option.disabled && "cursor-not-allowed opacity-50",
                          )}
                          disabled={option.disabled}
                          key={option.value}
                          keywords={option.keywords}
                          onSelect={() => toggleOption(option.value)}
                          role="option"
                        >
                          <div
                            aria-hidden="true"
                            className={cn(
                              "me-2 flex h-4 w-4 items-center justify-center rounded-sm border border-primary",
                              isSelected
                                ? "bg-primary text-primary-foreground"
                                : "opacity-50 [&_svg]:invisible",
                            )}
                          >
                            <CheckIcon className="h-4 w-4" />
                          </div>
                          {option.icon && (
                            <option.icon
                              aria-hidden="true"
                              className="me-2 h-4 w-4 text-muted-foreground"
                            />
                          )}
                          {option.thumbnailUrl ? (
                            <img
                              alt=""
                              className="me-2 h-8 w-8 rounded-sm object-cover"
                              src={option.thumbnailUrl}
                            />
                          ) : null}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{option.label}</span>
                            {option.description ? (
                              <span className="block truncate text-muted-foreground text-xs">
                                {option.description}
                              </span>
                            ) : null}
                          </span>
                          {renderOption?.(option)}
                        </CommandItem>
                      )
                    })}
                  </CommandGroup>
                )}
                {statusIndicator}
                <CommandSeparator />
                <CommandGroup>
                  <div className="flex items-center justify-between">
                    {selectedValues.length > 0 && (
                      <>
                        <CommandItem
                          className="flex-1 cursor-pointer justify-center"
                          onSelect={handleClear}
                        >
                          {labels.clear}
                        </CommandItem>
                        <Separator
                          className="flex h-full min-h-6"
                          orientation="vertical"
                        />
                      </>
                    )}
                    <CommandItem
                      className="max-w-full flex-1 cursor-pointer justify-center"
                      onSelect={() => setIsPopoverOpen(false)}
                    >
                      {labels.close}
                    </CommandItem>
                  </div>
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
          {animation > 0 && selectedValues.length > 0 && (
            <WandSparkles
              className={cn(
                "my-2 h-3 w-3 cursor-pointer bg-background text-foreground",
                isAnimating ? "" : "text-muted-foreground",
              )}
              onClick={() => setIsAnimating(!isAnimating)}
            />
          )}
        </Popover>
      </>
    )
  },
)

MultiSelect.displayName = "MultiSelect"
export type { MultiSelectGroup }
