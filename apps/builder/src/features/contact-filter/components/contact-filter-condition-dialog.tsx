"use client"

import {
  CONTACT_ACTIVITY_TRACKED_FIELDS,
  type ContactActivityValueSource,
  type FormFieldType,
  getContactActivityTrackingStartedAt,
  isContactActivityValueSource,
  type PostTrackingChannel,
  supportsPostTracking,
} from "@chatbotx.io/database/partials"
import { ComboboxField } from "@chatbotx.io/ui/components/form/combobox-field"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import { MultiSelectField } from "@chatbotx.io/ui/components/form/multi-select-field"
import {
  SelectField,
  type SelectOption,
} from "@chatbotx.io/ui/components/form/select-field"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import type { DateTimePickerProps } from "@chatbotx.io/ui/components/ui/date-picker"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@chatbotx.io/ui/components/ui/dialog"
import { Form } from "@chatbotx.io/ui/components/ui/form"
import { cn } from "@chatbotx.io/ui/lib/utils"
import {
  isValidDateTimeFilterValue,
  NEGATIVE_EXACT_MATCH_OPERATORS,
  valueContainsVariablePlaceholder,
} from "@chatbotx.io/utils/contact-filter-value-format"
import {
  canonicalBooleanLiteral,
  operatorTypes,
} from "@chatbotx.io/utils/custom-field"
import {
  SiInstagram,
  SiMessenger,
  SiThreads,
  SiThreadsHex,
  SiTiktok,
  SiTiktokHex,
} from "@icons-pack/react-simple-icons"
import { useFormatter, useTranslations } from "next-intl"
import { type ReactNode, useCallback, useMemo } from "react"
import { useForm, useWatch } from "react-hook-form"
import { PlainTextEditorField } from "@/components/tiptap/plain-text-editor-field"
import { FieldValuePickerPopover } from "@/features/custom-fields/components/field-value-picker-popover"
import {
  type ContactFilterCondition,
  singleContactFilterConditionSchema,
  singleFlowConditionFilterConditionSchema,
} from "../schema"
import { ActivityReferenceValueField } from "./activity-reference-value-field"
import {
  type ConditionOption,
  type ContactFilterConditionFormDraft,
  type FieldConfig,
  getBooleanOptions,
  getFieldOptions,
} from "./contact-filter-config"
import { CONTACT_FILTER_DIALOG_SIZE_CLASS } from "./contact-filter-dialog-layout"
import {
  getCouponTopicConditionOptions,
  getCouponTopicValueInputConfig,
  getDefaultCouponTopicValue,
} from "./coupon-topic-filter-config"
import {
  customFieldOperatorRequiresArrayValue,
  getCustomFieldConditionOptions,
  getCustomFieldValueInputConfig,
  getDefaultCustomFieldValue,
} from "./custom-field-filter-config"
import { InboxValueField } from "./inbox-value-field"
import {
  getLeaderboardScoreConditionOptions,
  getLeaderboardScoreValueInputConfig,
} from "./leaderboard-score-filter-config"
import {
  getDefaultPipelineItemValue,
  getPipelineItemConditionOptions,
  pipelineItemConfigName,
} from "./pipeline-item-filter-config"
import {
  getDefaultStaticFieldValue,
  getStaticFieldConditionOptions,
  getStaticFieldValueInputConfig,
  getTextListConfig,
  staticFieldOperatorRequiresArrayValue,
  type TextListConfig,
} from "./static-field-filter-config"
import { TagValueField } from "./tag-value-field"
import { TextListValueInput } from "./text-list-value-input"
import { useExactMatchValueError } from "./use-exact-match-value-error"
import { useChannelPostSelectOptions } from "./use-workspace-option-sources"
import {
  DATETIME_VALUE_INPUT_KINDS,
  type ResolvedValueInput,
  resolveValueInputKind,
  type ValueInputKind,
} from "./value-input-kind"

const OPERATORS_WITHOUT_VALUE: string[] = [
  operatorTypes.enum.isEmpty,
  operatorTypes.enum.isNotEmpty,
  operatorTypes.enum.used,
]

const getFirstEnabledOperator = (
  options: { value: string; disabled?: boolean }[],
) => options.find((option) => !option.disabled)?.value ?? ""

/**
 * Maps a raw form draft to the condition shape validated by
 * `singleFlowConditionFilterConditionSchema`. Static fields pass through unchanged;
 * a custom-field config (`customField:<id>`) becomes the dynamic
 * `{ field: "customField", customFieldId, valueType }` branch; a bot-field
 * config (`botField:<id>`) becomes `{ field: "botField", botFieldId, valueType }`;
 * a coupon-topic config (`couponTopic:<id>`) becomes
 * `{ field: "couponTopic", topicId }`.
 */
export const buildConditionDraft = (
  values: ContactFilterConditionFormDraft,
  config: FieldConfig | undefined,
) => {
  const operator = values.operator
  const shouldOmitValue = OPERATORS_WITHOUT_VALUE.includes(operator)

  if (config?.customFieldId) {
    const draft = {
      field: "customField" as const,
      customFieldId: config.customFieldId,
      valueType: config.formField,
      customFieldType: config.customFieldType,
      operator,
    }

    return shouldOmitValue ? draft : { ...draft, value: values.value }
  }

  if (config?.botFieldId) {
    const draft = {
      field: "botField" as const,
      botFieldId: config.botFieldId,
      valueType: config.formField,
      botFieldType: config.customFieldType,
      operator,
    }

    return shouldOmitValue ? draft : { ...draft, value: values.value }
  }

  if (config?.topicId) {
    const draft = {
      field: "couponTopic" as const,
      topicId: config.topicId,
      operator,
    }

    return shouldOmitValue ? draft : { ...draft, value: values.value }
  }

  if (config?.pipelineItem) {
    // `exists` uses isEmpty/isNotEmpty but still carries the status to look for.
    return {
      field: "pipelineItem" as const,
      attribute: config.pipelineItem.attribute,
      pipelineId: config.pipelineItem.pipelineId,
      operator,
      value: values.value,
    }
  }

  if (config?.leaderboardId) {
    return {
      field: "leaderboardScore" as const,
      leaderboardId: config.leaderboardId,
      operator,
      value: values.value,
    }
  }

  return shouldOmitValue
    ? {
        field: values.field,
        operator,
      }
    : values
}

const resolveDraftFieldName = (condition: ContactFilterCondition): string => {
  if (condition.field === "customField" && "customFieldId" in condition) {
    return `customField:${condition.customFieldId}`
  }
  if (condition.field === "botField" && "botFieldId" in condition) {
    return `botField:${condition.botFieldId}`
  }
  if (condition.field === "couponTopic" && "topicId" in condition) {
    return `couponTopic:${condition.topicId}`
  }
  if (condition.field === "leaderboardScore" && "leaderboardId" in condition) {
    return `leaderboardScore:${condition.leaderboardId}`
  }
  if (condition.field === "pipelineItem" && "attribute" in condition) {
    return pipelineItemConfigName(condition)
  }
  return condition.field
}

/**
 * Inverse of buildConditionDraft; used to prefill the edit form. The
 * machine-generated `ctwaRetarget` condition has no `operator` — it's never
 * actually routed here (its row renders a read-only chip with no edit
 * affordance), but the field is typed defensively since `ContactFilterCondition`
 * is a union.
 */
export const buildDraftFromCondition = (
  condition: ContactFilterCondition,
): ContactFilterConditionFormDraft => ({
  field: resolveDraftFieldName(condition),
  operator: "operator" in condition ? condition.operator : "",
  value:
    "value" in condition && condition.value !== undefined
      ? condition.value
      : "",
})

export const getConditionOptionsForConfig = (
  config: FieldConfig | undefined,
  conditionOptions: ConditionOption[],
): ConditionOption[] => {
  if (!config) {
    return []
  }
  // `botField` reuses the custom-field operator rules unchanged (see the
  // `FieldConfig` doc comment on `customFieldType`).
  if (config.customFieldId || config.botFieldId) {
    return getCustomFieldConditionOptions(config, conditionOptions)
  }
  if (config.topicId) {
    return getCouponTopicConditionOptions(conditionOptions)
  }
  if (config.leaderboardId) {
    return getLeaderboardScoreConditionOptions(conditionOptions)
  }
  if (config.pipelineItem) {
    return getPipelineItemConditionOptions(config, conditionOptions)
  }
  return getStaticFieldConditionOptions(config, conditionOptions)
}

export const getDefaultConditionValue = (
  config: FieldConfig | undefined,
  operator: string,
): string | string[] => {
  if (config?.customFieldId || config?.botFieldId) {
    return getDefaultCustomFieldValue(config, operator)
  }
  if (config?.topicId) {
    return getDefaultCouponTopicValue(config, operator)
  }
  if (config?.leaderboardId) {
    return ""
  }
  if (config?.pipelineItem) {
    return getDefaultPipelineItemValue(config)
  }
  return getDefaultStaticFieldValue(config, operator)
}

export const getResetDraftForField = (
  config: FieldConfig | undefined,
  conditionOptions: ConditionOption[],
): Pick<ContactFilterConditionFormDraft, "operator" | "value"> => {
  const operator = getFirstEnabledOperator(
    getConditionOptionsForConfig(config, conditionOptions),
  )
  return {
    operator,
    value: getDefaultConditionValue(config, operator),
  }
}

type ContactFilterValueFieldsProps = {
  /** `null` when operator is empty / isEmpty / isNotEmpty or no field selected */
  valueType: FormFieldType | null
  valueOptions: SelectOption[]
  customFieldInput?: ResolvedValueInput
  /** True when the active field is a custom field or bot field (not static). */
  isDynamicField?: boolean
  isChannelPost?: boolean
  /** True for the Tags field, whose picker searches and pages on the server. */
  isTag?: boolean
  /** True for the Inbox field, whose picker shows each page's picture. */
  isInbox?: boolean
  /** Set for fields whose values are searched on the server. */
  activityValueSource?: ContactActivityValueSource
  /** Names of the values already chosen (from `FieldConfig.valueLabels`). */
  selectedValueOptions?: SelectOption[]
  enableVariables: boolean
  /** Sample value for a typed input's placeholder (a channel id's example). */
  example?: string
  /** How a pasted list is read; set only for fields whose list is typed, not picked. */
  textList?: TextListConfig
  hourCycle?: DateTimePickerProps["hourCycle"]
}

type FreeTextInputKind = "text" | "number" | "date" | "datetime" | "boolean"

type FilterValueInputProps = {
  name: string
  kind: FreeTextInputKind
  enableVariables: boolean
  label?: string
  placeholder?: string
  hourCycle?: DateTimePickerProps["hourCycle"]
}

type ValueRenderContext = {
  enableVariables: boolean
  valueOptions: SelectOption[]
  example?: string
  textList?: TextListConfig
  hourCycle?: DateTimePickerProps["hourCycle"]
}

const FILTER_VALUE_INPUT_CONFIG = {
  text: {
    placeholderKey: "condition.valuePlaceholder",
    type: undefined,
  },
  number: {
    placeholderKey: "condition.valuePlaceholder",
    type: "number",
  },
  date: {
    placeholderKey: "condition.datePlaceholder",
    type: undefined,
  },
  datetime: {
    placeholderKey: "condition.datetimePlaceholder",
    type: undefined,
  },
  boolean: {
    placeholderKey: "condition.valuePlaceholder",
    type: undefined,
  },
} as const satisfies Record<
  FreeTextInputKind,
  { placeholderKey: string; type: "number" | undefined }
>

/**
 * One icon per post-tracking channel. Typed against `PostTrackingChannel`, so
 * adding a channel to the capability list is a compile error until it gets one.
 */
const POST_CHANNEL_ICONS: Record<
  PostTrackingChannel,
  { Icon: typeof SiInstagram; fill?: string; className?: string }
> = {
  instagram: { Icon: SiInstagram },
  messenger: { Icon: SiMessenger },
  // Same brand fills and dark-mode classes as the inbox icons.
  threads: {
    Icon: SiThreads,
    fill: SiThreadsHex,
    className: "dark:fill-zinc-100",
  },
  tiktok: {
    Icon: SiTiktok,
    fill: SiTiktokHex,
    className:
      "[paint-order:stroke_fill] stroke-2 stroke-white dark:fill-zinc-100 dark:stroke-zinc-900",
  },
}

const PostChannelIcon = ({ channel }: { channel: string | undefined }) => {
  if (!(channel && supportsPostTracking(channel))) {
    return null
  }
  const { Icon, fill, className } = POST_CHANNEL_ICONS[channel]
  return (
    <Icon
      aria-hidden="true"
      className={cn("ms-2 size-4", className)}
      fill={fill}
    />
  )
}

const BooleanValueField = () => {
  const t = useTranslations()

  return <SelectField name="value" options={getBooleanOptions(t)} />
}

const FilterValueInput = ({
  name,
  kind,
  enableVariables,
  label,
  placeholder: examplePlaceholder,
  hourCycle,
}: FilterValueInputProps) => {
  const t = useTranslations()
  const inputConfig = FILTER_VALUE_INPUT_CONFIG[kind]
  const placeholder = examplePlaceholder ?? t(inputConfig.placeholderKey)

  const renderInput = (inputKey?: number) =>
    enableVariables ? (
      <PlainTextEditorField
        formItemClassName="w-full"
        inline
        key={inputKey}
        label={label}
        name={name}
        placeholder={placeholder}
        showEmojiPicker={false}
      />
    ) : (
      <InputField
        key={inputKey}
        label={label}
        name={name}
        placeholder={placeholder}
        type={inputConfig.type}
      />
    )

  // Temporal and boolean values get a click-to-open picker (calendar + time,
  // or true/false) on top of the free text input, same as the Set Custom
  // Field step editor. The filter datetime format has no seconds (see
  // `condition.datetimePlaceholder`).
  if (kind === "date" || kind === "datetime" || kind === "boolean") {
    return (
      <FieldValuePickerPopover
        hourCycle={hourCycle}
        kind={kind}
        name={name}
        withSeconds={false}
      >
        {renderInput}
      </FieldValuePickerPopover>
    )
  }

  return renderInput()
}

const IntervalValueInput = ({
  kind,
  enableVariables,
  hourCycle,
}: {
  kind: "number" | "datetime"
  enableVariables: boolean
  hourCycle?: DateTimePickerProps["hourCycle"]
}) => {
  const t = useTranslations()

  return (
    <div className="flex flex-col gap-2">
      <FilterValueInput
        enableVariables={enableVariables}
        hourCycle={hourCycle}
        kind={kind}
        label={t("fields.from.label")}
        name="value.0"
      />
      <FilterValueInput
        enableVariables={enableVariables}
        hourCycle={hourCycle}
        kind={kind}
        label={t("fields.to.label")}
        name="value.1"
      />
    </div>
  )
}

const ExampleTextInput = ({
  enableVariables,
  example,
}: Pick<ValueRenderContext, "enableVariables" | "example">) => {
  const t = useTranslations()

  return (
    <FilterValueInput
      enableVariables={enableVariables}
      kind="text"
      name="value"
      placeholder={
        example ? t("condition.valueExample", { example }) : undefined
      }
    />
  )
}

const TextListInput = ({ textList, example }: ValueRenderContext) => {
  const t = useTranslations()
  // Free-text ids may hold commas, so only line breaks separate a pasted list.
  const instructions = t(
    textList?.freeText
      ? "condition.textList.placeholderLines"
      : "condition.textList.placeholder",
  )

  return textList ? (
    <TextListValueInput
      freeText={textList.freeText}
      name="value"
      normalize={textList.normalize}
      placeholder={
        example
          ? `${instructions}\n${t("condition.valueExample", { example })}`
          : instructions
      }
    />
  ) : null
}

const VALUE_INPUT_RENDERERS = {
  none: () => null,
  text: (ctx) => <ExampleTextInput {...ctx} />,
  textList: (ctx) => <TextListInput {...ctx} />,
  number: ({ enableVariables }) => (
    <FilterValueInput
      enableVariables={enableVariables}
      kind="number"
      name="value"
    />
  ),
  date: ({ enableVariables }) => (
    <FilterValueInput
      enableVariables={enableVariables}
      kind="date"
      name="value"
    />
  ),
  datetime: ({ enableVariables, hourCycle }) => (
    <FilterValueInput
      enableVariables={enableVariables}
      hourCycle={hourCycle}
      kind="datetime"
      name="value"
    />
  ),
  boolean: () => <BooleanValueField />,
  select: ({ valueOptions }) => (
    <SelectField name="value" options={valueOptions} />
  ),
  multiSelect: ({ valueOptions }) => (
    <MultiSelectField name="value" options={valueOptions} />
  ),
  numberInterval: ({ enableVariables }) => (
    <IntervalValueInput enableVariables={enableVariables} kind="number" />
  ),
  datetimeInterval: ({ enableVariables, hourCycle }) => (
    <IntervalValueInput
      enableVariables={enableVariables}
      hourCycle={hourCycle}
      kind="datetime"
    />
  ),
} as const satisfies Record<
  ValueInputKind,
  (ctx: ValueRenderContext) => ReactNode
>

export const isValidDateTimeConditionValue = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    return value.every(isValidDateTimeConditionValue)
  }
  return (
    typeof value === "string" &&
    (valueContainsVariablePlaceholder(value) ||
      isValidDateTimeFilterValue(value))
  )
}

const parseSaveableCondition = ({
  draft,
  config,
  valueInputKind,
  enableVariables,
}: {
  draft: ContactFilterConditionFormDraft
  config: FieldConfig | undefined
  valueInputKind: ValueInputKind
  enableVariables: boolean
}): ContactFilterCondition | null => {
  // Only the flow Condition step runs variables, so only it may keep a
  // `{{placeholder}}` as a value; other surfaces read it as literal text and
  // reject it only where normalization fails.
  const conditionSchema = enableVariables
    ? singleFlowConditionFilterConditionSchema
    : singleContactFilterConditionSchema
  const parsed = conditionSchema.safeParse(buildConditionDraft(draft, config))
  if (!parsed.success) {
    return null
  }

  if (
    DATETIME_VALUE_INPUT_KINDS.has(valueInputKind) &&
    !isValidDateTimeConditionValue(draft.value)
  ) {
    return null
  }

  // Free-typed boolean values (dynamic custom/bot fields only) must be a
  // recognized literal (or a runtime {{variable}}), and are canonicalized to
  // "true"/"false" so the SQL predicate and the condition summary see one
  // spelling. Static booleans are deliberately excluded: they keep the
  // select UI, their SQL evaluator compares the raw string, and rewriting a
  // legacy API-saved value on edit would silently change its evaluation.
  if (
    valueInputKind === "boolean" &&
    (config?.customFieldId || config?.botFieldId) &&
    "value" in parsed.data &&
    typeof parsed.data.value === "string" &&
    !valueContainsVariablePlaceholder(parsed.data.value)
  ) {
    const canonical = canonicalBooleanLiteral(parsed.data.value)
    if (canonical === null) {
      return null
    }
    return { ...parsed.data, value: canonical }
  }

  return parsed.data
}

const ContactFilterValueFields = ({
  valueType,
  valueOptions,
  customFieldInput,
  isDynamicField,
  isChannelPost = false,
  isTag = false,
  isInbox = false,
  activityValueSource,
  selectedValueOptions,
  enableVariables,
  example,
  textList,
  hourCycle,
}: ContactFilterValueFieldsProps) => {
  const kind = resolveValueInputKind(customFieldInput, valueType)

  // Custom/bot boolean fields keep free typing (values are compared
  // canonically in SQL) with a click-to-open true/false picker, mirroring the
  // Set Custom Field step. Static boolean fields (strict "true"/"false"
  // schema) keep the plain select.
  if (kind === "boolean" && isDynamicField) {
    return (
      <FilterValueInput
        enableVariables={enableVariables}
        kind="boolean"
        name="value"
      />
    )
  }

  if (kind === "multiSelect" && isChannelPost) {
    return <ChannelPostValueField />
  }

  if (kind === "multiSelect" && isTag) {
    return <TagValueField selectedOptions={selectedValueOptions} />
  }

  if (kind === "multiSelect" && isInbox) {
    return <InboxValueField options={valueOptions} />
  }

  if (kind === "multiSelect" && activityValueSource) {
    return (
      <ActivityReferenceValueField
        fixedOptions={valueOptions}
        selectedOptions={selectedValueOptions}
        source={activityValueSource}
      />
    )
  }

  return VALUE_INPUT_RENDERERS[kind]({
    enableVariables,
    valueOptions,
    example,
    textList,
    hourCycle,
  })
}

/**
 * Multi-select of the workspace's channel posts, searched and paged on the
 * server. `name` is the form field holding the selected ids (default `value`,
 * the contact filter's), so a trigger condition can reuse it.
 */
export const ChannelPostValueField = ({
  name = "value",
  inboxId,
}: {
  name?: string
  /** Lists only the posts of this inbox (page or account). */
  inboxId?: string
}) => {
  const t = useTranslations()
  const value: unknown = useWatch({ name })
  const selectedIds = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : []
  const { error, isLoading, onReachEnd, onSearchValueChange, options, retry } =
    useChannelPostSelectOptions(selectedIds, inboxId)
  const statusIndicator = error ? (
    <div className="px-2 py-1.5 text-center">
      <button className="text-sm underline" onClick={retry} type="button">
        {t("states.error")}: {t("actions.retry")}
      </button>
    </div>
  ) : null
  let emptyIndicator: ReactNode | undefined
  if (error) {
    emptyIndicator = statusIndicator
  } else if (isLoading) {
    emptyIndicator = t("actions.loading")
  }

  return (
    <MultiSelectField
      emptyIndicator={emptyIndicator}
      hideSelectAll
      name={name}
      onReachEnd={onReachEnd}
      onSearchValueChange={onSearchValueChange}
      options={options}
      renderOption={(option) => (
        <>
          <PostChannelIcon channel={option.channel} />
          {option.href ? (
            <a
              aria-label={t("condition.openPost", { post: option.label })}
              className="ms-2 text-muted-foreground text-xs underline"
              href={option.href}
              onClick={(event) => event.stopPropagation()}
              rel="noreferrer"
              target="_blank"
            >
              {t("condition.openPostLink")}
            </a>
          ) : null}
        </>
      )}
      serverSearch
      statusIndicator={statusIndicator}
    />
  )
}

type ContactFilterConditionDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  initialDraft: ContactFilterConditionFormDraft
  onSubmit: (data: ContactFilterCondition) => void
  configs: FieldConfig[]
  conditionOptions: ConditionOption[]
  enableVariables?: boolean
  hourCycle?: DateTimePickerProps["hourCycle"]
}

export const ContactFilterConditionDialog = ({
  open,
  onOpenChange,
  title,
  initialDraft,
  onSubmit,
  configs,
  conditionOptions,
  enableVariables = false,
  hourCycle,
}: ContactFilterConditionDialogProps) => {
  const t = useTranslations()
  const form = useForm<ContactFilterConditionFormDraft>({
    defaultValues: initialDraft,
  })
  const { control, setValue, getValues, handleSubmit, setError, clearErrors } =
    form

  const format = useFormatter()
  const watchField = useWatch({ control, name: "field" })
  // No backfill: these filters only know activity since tracking began.
  const isTrackedField = CONTACT_ACTIVITY_TRACKED_FIELDS.some(
    (field) => field === watchField,
  )
  const trackingStartedAt = isTrackedField
    ? getContactActivityTrackingStartedAt(watchField)
    : undefined
  const watchOperator = useWatch({ control, name: "operator" })
  const watchValue = useWatch({ control, name: "value" })

  const activeConfig = useMemo(
    () => configs.find((config) => config.name === watchField),
    [configs, watchField],
  )

  const fieldOptions = useMemo(() => getFieldOptions(configs, t), [configs, t])

  const activeOperationsList = useMemo(
    () => getConditionOptionsForConfig(activeConfig, conditionOptions),
    [activeConfig, conditionOptions],
  )

  const { valueType, valueOptions } = useMemo<{
    valueType: FormFieldType | null
    valueOptions: SelectOption[]
  }>(() => {
    // Drive the value input off the selected field, not the operator: as soon as
    // a field is chosen its value input shows. Only hide it for operators that
    // genuinely take no value (isEmpty / isNotEmpty).
    if (!activeConfig) {
      return { valueType: null, valueOptions: [] }
    }
    // Pipeline conditions always carry a value, even `isEmpty`/`isNotEmpty`.
    if (
      !activeConfig.pipelineItem &&
      watchOperator &&
      OPERATORS_WITHOUT_VALUE.includes(watchOperator)
    ) {
      return { valueType: null, valueOptions: [] }
    }
    // A field can offer other values for `in` / `notIn` (`setOptions`).
    const isSetOperator =
      watchOperator === operatorTypes.enum.in ||
      watchOperator === operatorTypes.enum.notIn
    if (isSetOperator && activeConfig.setOptions) {
      return {
        valueType: activeConfig.formField,
        valueOptions: activeConfig.setOptions,
      }
    }
    return {
      valueType: activeConfig.formField,
      valueOptions: activeConfig.options ?? [],
    }
  }, [watchOperator, activeConfig])

  const customFieldInput = useMemo(
    () => getCustomFieldValueInputConfig(activeConfig, watchOperator),
    [activeConfig, watchOperator],
  )
  const couponTopicInput = useMemo(
    () => getCouponTopicValueInputConfig(activeConfig, watchOperator),
    [activeConfig, watchOperator],
  )
  const staticFieldInput = useMemo(
    () => getStaticFieldValueInputConfig(activeConfig, watchOperator),
    [activeConfig, watchOperator],
  )
  const leaderboardScoreInput = useMemo(
    () => getLeaderboardScoreValueInputConfig(activeConfig),
    [activeConfig],
  )
  const resolvedFieldInput =
    customFieldInput ??
    couponTopicInput ??
    leaderboardScoreInput ??
    staticFieldInput
  const valueInputKind = useMemo(
    () => resolveValueInputKind(resolvedFieldInput, valueType),
    [resolvedFieldInput, valueType],
  )

  const textList = useMemo(
    () => getTextListConfig(activeConfig, enableVariables),
    [activeConfig, enableVariables],
  )
  const isListInput = valueInputKind === "textList"
  useExactMatchValueError({
    field: watchField,
    operator: watchOperator,
    value: watchValue,
    label: activeConfig?.label ?? "",
    enableVariables,
    setError,
    clearErrors,
  })
  // A negative operator on a channel id also matches contacts without that channel.
  const showsMissingChannelHint =
    activeConfig?.identifier !== undefined &&
    NEGATIVE_EXACT_MATCH_OPERATORS.has(watchOperator)

  const canSaveCondition = useMemo(() => {
    if (!(watchField && watchOperator)) {
      return false
    }

    const draft = {
      field: watchField,
      operator: watchOperator,
      value: watchValue ?? "",
    } satisfies ContactFilterConditionFormDraft

    return (
      parseSaveableCondition({
        draft,
        config: activeConfig,
        valueInputKind,
        enableVariables,
      }) !== null
    )
  }, [
    watchField,
    watchOperator,
    watchValue,
    activeConfig,
    valueInputKind,
    enableVariables,
  ])

  const triggerFieldChange = useCallback(
    (nextField: string) => {
      const nextConfig = configs.find((config) => config.name === nextField)
      const resetDraft = getResetDraftForField(nextConfig, conditionOptions)
      setValue("operator", resetDraft.operator)
      setValue("value", resetDraft.value)
    },
    [configs, conditionOptions, setValue],
  )

  const triggerOperatorChange = useCallback(
    (nextOperator?: string) => {
      const currentValue = getValues("value")
      if (activeConfig?.pipelineItem) {
        // Every operator of an attribute takes the same value shape.
        return
      }
      if (nextOperator && OPERATORS_WITHOUT_VALUE.includes(nextOperator)) {
        setValue("value", "")
        return
      }
      const isCustomOrBotFieldConfig =
        activeConfig?.customFieldId || activeConfig?.botFieldId
      if (
        isCustomOrBotFieldConfig &&
        customFieldOperatorRequiresArrayValue(nextOperator)
      ) {
        if (Array.isArray(currentValue)) {
          return
        }
        setValue(
          "value",
          getDefaultConditionValue(activeConfig, nextOperator ?? ""),
        )
        return
      }
      if (
        !isCustomOrBotFieldConfig &&
        staticFieldOperatorRequiresArrayValue(activeConfig, nextOperator)
      ) {
        if (Array.isArray(currentValue)) {
          return
        }
        setValue(
          "value",
          getDefaultConditionValue(activeConfig, nextOperator ?? ""),
        )
        return
      }
      if (Array.isArray(currentValue)) {
        setValue("value", "")
      }
    },
    [activeConfig, getValues, setValue],
  )

  const handleCancel = useCallback(() => {
    onOpenChange(false)
  }, [onOpenChange])

  const submitCondition = handleSubmit(() => {
    const parsed = parseSaveableCondition({
      draft: getValues(),
      config: activeConfig,
      valueInputKind,
      enableVariables,
    })
    if (!parsed) {
      return
    }

    onSubmit(parsed)
    onOpenChange(false)
  })

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent
        className={`${CONTACT_FILTER_DIALOG_SIZE_CLASS} overflow-visible`}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription />
        </DialogHeader>

        <Form {...form}>
          <form
            className="flex flex-col gap-6"
            onSubmit={(event) => {
              event.stopPropagation()
              event.preventDefault()
              submitCondition()
            }}
          >
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <ComboboxField
                className="overflow-hidden truncate"
                emptyText={t("actions.noRecordFound")}
                name="field"
                options={fieldOptions}
                placeholder={t("actions.pleaseSelect")}
                popoverClassName="w-[var(--anchor-width)]"
                portal
                triggerValueChange={triggerFieldChange}
              />
              <SelectField
                name="operator"
                options={activeOperationsList}
                triggerValueChange={triggerOperatorChange}
              />
              <div
                className={cn(
                  isListInput
                    ? "md:col-span-3"
                    : // The cell clips a long input value; the reason under it must wrap.
                      "min-w-0 overflow-hidden truncate [&_[data-slot=form-message]]:whitespace-normal",
                )}
              >
                <ContactFilterValueFields
                  activityValueSource={
                    isContactActivityValueSource(activeConfig?.optionSource)
                      ? activeConfig.optionSource
                      : undefined
                  }
                  customFieldInput={resolvedFieldInput}
                  enableVariables={enableVariables}
                  example={activeConfig?.identifier?.example}
                  hourCycle={hourCycle}
                  isChannelPost={activeConfig?.optionSource === "channelPosts"}
                  isDynamicField={Boolean(
                    activeConfig?.customFieldId || activeConfig?.botFieldId,
                  )}
                  isInbox={activeConfig?.optionSource === "inboxes"}
                  isTag={activeConfig?.optionSource === "tags"}
                  selectedValueOptions={activeConfig?.valueLabels}
                  textList={textList}
                  valueOptions={valueOptions}
                  valueType={valueType}
                />
              </div>
            </div>

            {showsMissingChannelHint ? (
              <p className="text-muted-foreground text-xs">
                {t("condition.identifier.negativeHint", {
                  field: activeConfig?.label ?? "",
                })}
              </p>
            ) : null}

            {activeConfig?.hint ? (
              <p className="text-muted-foreground text-xs">
                {activeConfig.hint}
              </p>
            ) : null}

            {isTrackedField && trackingStartedAt ? (
              <p className="text-muted-foreground text-xs">
                {t("condition.trackingSince", {
                  date: format.dateTime(new Date(trackingStartedAt), {
                    dateStyle: "medium",
                  }),
                })}
              </p>
            ) : null}

            <div className="flex justify-end gap-2">
              <Button
                onClick={handleCancel}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t("actions.cancel")}
              </Button>
              <Button
                className="w-20"
                disabled={!canSaveCondition}
                size="sm"
                type="submit"
              >
                {t("actions.save")}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

type ContactFilterConditionEditDialogProps = {
  condition: ContactFilterCondition
  onSubmit: (data: ContactFilterCondition) => void
  onClose: () => void
  configs: FieldConfig[]
  conditionOptions: ConditionOption[]
  enableVariables?: boolean
  hourCycle?: DateTimePickerProps["hourCycle"]
}

export const ContactFilterConditionEditDialog = ({
  condition,
  onSubmit,
  onClose,
  configs,
  conditionOptions,
  enableVariables = false,
  hourCycle,
}: ContactFilterConditionEditDialogProps) => {
  const t = useTranslations()

  return (
    <ContactFilterConditionDialog
      conditionOptions={conditionOptions}
      configs={configs}
      enableVariables={enableVariables}
      hourCycle={hourCycle}
      initialDraft={buildDraftFromCondition(condition)}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose()
        }
      }}
      onSubmit={onSubmit}
      open
      title={t("actions.editFeature", {
        feature: t("fields.condition.label"),
      })}
    />
  )
}
