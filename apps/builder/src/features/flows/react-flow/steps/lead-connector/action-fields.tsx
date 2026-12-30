"use client"

import {
  LEAD_CONNECTOR_ACTION_SPECS,
  LEAD_CONNECTOR_DEFAULT_LIMIT,
  LEAD_CONNECTOR_FIELD_KEYS,
  type LeadConnectorAction,
  type LeadConnectorFieldKey,
  type LeadConnectorFields,
  type LeadConnectorRequest,
  type LeadConnectorStepSchema,
  leadConnectorActions,
  leadConnectorCalendarEventsOptions,
  leadConnectorOpportunityStatuses,
  leadConnectorSearchStatuses,
} from "@chatbotx.io/flow-config"
import { InputField } from "@chatbotx.io/ui/components/form/input-field"
import {
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useFormField,
} from "@chatbotx.io/ui/components/ui/form"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { useTranslations } from "next-intl"
import { useEffect, useRef, useState } from "react"
import {
  type ControllerRenderProps,
  type FieldPath,
  useFormContext,
  useWatch,
} from "react-hook-form"
import { PlainTextTiptapEditor } from "@/components/tiptap/plain-text-tiptap-editor"
import { leadConnectorActionLabelKeys } from "./action-labels"

/** Every action's fields side by side, so switching back finds its values. */
export type LeadConnectorFormValues = {
  request: {
    action: LeadConnectorAction
    fields: Record<LeadConnectorFieldKey, string>
  }
  keysToRemove: string
  mapping: { jsonPath: string; outputFieldId: string; fallback: string }[]
}
type FieldName = FieldPath<LeadConnectorFormValues>

export const toRequestFormValues = ({
  request,
  keysToRemove,
}: LeadConnectorStepSchema): Omit<LeadConnectorFormValues, "mapping"> => {
  const defaults: LeadConnectorFields = {
    limit: String(LEAD_CONNECTOR_DEFAULT_LIMIT),
    getCalendarEvents: leadConnectorCalendarEventsOptions.enum.default,
  }
  return {
    request: {
      action: request.action,
      fields: Object.fromEntries(
        LEAD_CONNECTOR_FIELD_KEYS.map((key) => [
          key,
          request.fields[key] ?? defaults[key] ?? "",
        ]),
      ) as LeadConnectorFormValues["request"]["fields"],
    },
    keysToRemove: keysToRemove ?? "",
  }
}

/** What each action does not accept is left out: only a search takes `all`. */
const isSent = (
  action: LeadConnectorAction,
  key: LeadConnectorFieldKey,
  value: string,
): boolean => {
  if (key === "status" && value === leadConnectorSearchStatuses.enum.all) {
    return action === "searchOpportunities"
  }
  if (key === "getCalendarEvents") {
    return value !== leadConnectorCalendarEventsOptions.enum.default
  }
  return value.trim() !== ""
}

/** The request as the current action would send and save it. */
export const buildRequest = ({
  request: { action, fields },
  keysToRemove,
}: Pick<LeadConnectorFormValues, "request" | "keysToRemove">): {
  request: LeadConnectorRequest
  keysToRemove?: string
} => {
  const spec = LEAD_CONNECTOR_ACTION_SPECS[action]
  const sent = spec.fields.filter((key) => isSent(action, key, fields[key]))
  const keys = spec.effect === "read" ? keysToRemove.trim() : ""
  return {
    request: {
      action,
      fields: Object.fromEntries(sent.map((key) => [key, fields[key]])),
    },
    ...(keys ? { keysToRemove: keys } : {}),
  }
}

export const FIELD_LABEL_KEYS = {
  query: "leadConnector.editor.fields.query",
  limit: "leadConnector.editor.fields.limit",
  crmContactId: "fields.contactId.label",
  crmOpportunityId: "leadConnector.editor.fields.opportunityId",
  crmPipelineId: "leadConnector.editor.fields.pipelineId",
  crmStageId: "leadConnector.editor.fields.stageId",
  crmUserId: "leadConnector.editor.fields.assignedTo",
  crmCampaignId: "leadConnector.editor.fields.campaignId",
  status: "fields.status.label",
  firstName: "fields.firstName.label",
  lastName: "fields.lastName.label",
  name: "fields.name.label",
  email: "fields.email.label",
  phone: "fields.phone.label",
  address1: "leadConnector.editor.fields.address",
  city: "leadConnector.editor.fields.city",
  state: "leadConnector.editor.fields.state",
  postalCode: "leadConnector.editor.fields.postalCode",
  country: "leadConnector.editor.fields.country",
  website: "leadConnector.editor.fields.website",
  tags: "fields.tags.label",
  customFields: "fields.customFields.label",
  monetaryValue: "leadConnector.editor.fields.monetaryValue",
  getCalendarEvents: "leadConnector.editor.fields.calendarEvents",
} as const satisfies Record<LeadConnectorFieldKey, string>

const CUSTOM_FIELDS_EXAMPLE = '[{"id":"abc123","fieldValue":"Gold"}]'

const RequiredMark = () => (
  <span aria-hidden="true" className="text-destructive">
    *
  </span>
)

type VariableEditorProps = {
  field: Pick<ControllerRenderProps, "value" | "onChange" | "ref">
  label: string
  required?: boolean
  multiline?: boolean
  /** Shares its form item with another control, which keeps the item's id. */
  isSecondary?: boolean
}

/** The text box itself, with the variable picker; its label is `FormLabel`'s. */
const VariableEditor = ({
  field,
  label,
  required = false,
  multiline = false,
  isSecondary = false,
}: VariableEditorProps) => {
  const t = useTranslations()
  const { error, formItemId, formDescriptionId, formMessageId } = useFormField()
  const wrapperRef = useRef<HTMLDivElement>(null)
  // The editor owns its text once mounted; nothing else writes these values.
  const [initValue] = useState<string>(field.value)
  const { ref } = field

  // Lets the form move the focus here when the value is refused.
  useEffect(() => {
    ref({
      focus: () =>
        wrapperRef.current
          ?.querySelector<HTMLElement>('[role="textbox"]')
          ?.focus(),
    })
  }, [ref])

  return (
    <div className="min-w-0" ref={wrapperRef}>
      <PlainTextTiptapEditor
        disableLineBreaks={!multiline}
        editorAttributes={{
          role: "textbox",
          "aria-label": label,
          "aria-multiline": String(multiline),
          "aria-required": String(required),
          "aria-invalid": String(Boolean(error)),
          "aria-describedby": `${formDescriptionId} ${formMessageId}`,
          ...(isSecondary ? {} : { id: formItemId }),
        }}
        includeBotFieldVariables
        includeCouponVariables
        includePipelineVariables
        includePostCommentVariables
        includeRawCustomFieldVariables
        initValue={initValue}
        inline={!multiline}
        onChange={(value) => {
          if (value !== field.value) {
            field.onChange(value)
          }
        }}
        placeholder=""
        plainText
        showEmojiPicker={false}
        variablePickerLabel={`${t("actions.addVariable")}: ${label}`}
      />
    </div>
  )
}

/** A click on the label of a `contenteditable` does not focus it by itself. */
const focusEditor = (event: { currentTarget: HTMLLabelElement }) =>
  document.getElementById(event.currentTarget.htmlFor)?.focus()

type VariableTextFieldProps = {
  name: FieldName
  label: string
  /** Names the box for assistive tech where the label is not shown. */
  hideLabel?: boolean
  required?: boolean
  multiline?: boolean
  description?: string
  /** Fields whose errors depend on this one. */
  deps?: FieldName[]
}

export const VariableTextField = ({
  name,
  label,
  hideLabel = false,
  required = false,
  multiline,
  description,
  deps,
}: VariableTextFieldProps) => {
  const { control } = useFormContext<LeadConnectorFormValues>()
  return (
    <FormField
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <FormItem className="min-w-0">
          {hideLabel ? null : (
            <FormLabel className="gap-1" onClick={focusEditor}>
              {label}
              {required ? <RequiredMark /> : null}
            </FormLabel>
          )}
          <VariableEditor
            field={field}
            label={label}
            multiline={multiline}
            required={required}
          />
          {/* The rule doubles as the error of "email or phone". */}
          {description && fieldState.error?.message !== description ? (
            <FormDescription className="break-words text-xs">
              {description}
            </FormDescription>
          ) : null}
          <FormMessage />
        </FormItem>
      )}
      rules={{ deps }}
    />
  )
}

type Option = { value: string; label: string }

const NO_STATUS = "__none__"
const VARIABLE_STATUS = "__variable__"

const STATUS_LABEL_KEYS = {
  open: "leadConnector.editor.statuses.open",
  won: "leadConnector.editor.statuses.won",
  lost: "leadConnector.editor.statuses.lost",
  abandoned: "leadConnector.editor.statuses.abandoned",
  all: "leadConnector.editor.statuses.all",
} as const

type ActionFieldProps = {
  action: LeadConnectorAction
  label: string
  required: boolean
}

/** One of the known statuses, or a variable typed into a box below. */
const StatusField = ({ action, label, required }: ActionFieldProps) => {
  const t = useTranslations()
  const { control, getValues } = useFormContext<LeadConnectorFormValues>()
  const [usesVariable, setUsesVariable] = useState(() => {
    const status = getValues("request.fields.status")
    return (
      status !== "" && !leadConnectorSearchStatuses.safeParse(status).success
    )
  })

  const statuses =
    action === "searchOpportunities"
      ? leadConnectorSearchStatuses.options
      : leadConnectorOpportunityStatuses.options
  const options: Option[] = [
    ...(required ? [] : [{ value: NO_STATUS, label: "----" }]),
    ...statuses.map((status) => ({
      value: status,
      label: t(STATUS_LABEL_KEYS[status]),
    })),
    {
      value: VARIABLE_STATUS,
      label: t("leadConnector.editor.statuses.variable"),
    },
  ]

  return (
    <FormField
      control={control}
      name="request.fields.status"
      render={({ field }) => {
        const known = statuses.find((status) => status === field.value)
        return (
          <FormItem className="min-w-0">
            <FormLabel className="gap-1">
              {label}
              {required ? <RequiredMark /> : null}
            </FormLabel>
            <Select
              items={options}
              onValueChange={(value) => {
                setUsesVariable(value === VARIABLE_STATUS)
                field.onChange(
                  value === VARIABLE_STATUS || value === NO_STATUS ? "" : value,
                )
              }}
              value={usesVariable ? VARIABLE_STATUS : (known ?? null)}
            >
              <FormControl>
                <SelectTrigger
                  aria-required={required}
                  className="w-full"
                  ref={usesVariable ? undefined : field.ref}
                >
                  <SelectValue placeholder={t("actions.pleaseSelect")} />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {options.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {usesVariable ? (
              <VariableEditor
                field={field}
                isSecondary
                label={label}
                required={required}
              />
            ) : null}
            <FormMessage />
          </FormItem>
        )
      }}
    />
  )
}

const CalendarEventsField = ({ label }: Pick<ActionFieldProps, "label">) => {
  const t = useTranslations()
  const { control } = useFormContext<LeadConnectorFormValues>()
  const { enum: values } = leadConnectorCalendarEventsOptions
  const options: Option[] = [
    { value: values.default, label: t("leadConnector.editor.calendarDefault") },
    { value: values.yes, label: t("condition.yes") },
    { value: values.no, label: t("condition.no") },
  ]
  return (
    <FormField
      control={control}
      name="request.fields.getCalendarEvents"
      render={({ field }) => (
        <FormItem>
          <FormLabel>{label}</FormLabel>
          <Select
            items={options}
            onValueChange={field.onChange}
            value={field.value}
          >
            <FormControl>
              <SelectTrigger className="w-full" ref={field.ref}>
                <SelectValue />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormItem>
      )}
    />
  )
}

type ActionSelectProps = { onActionChange: () => void }

const ActionSelect = ({ onActionChange }: ActionSelectProps) => {
  const t = useTranslations()
  const { control } = useFormContext<LeadConnectorFormValues>()
  const groupLabels = {
    contacts: t("fields.contacts.label"),
    opportunities: t("leadConnector.editor.groups.opportunities"),
  }
  const items: Option[] = leadConnectorActions.options.map((action) => ({
    value: action,
    label: t(leadConnectorActionLabelKeys[action]),
  }))

  return (
    <FormField
      control={control}
      name="request.action"
      render={({ field }) => (
        <FormItem>
          <FormLabel>{t("leadConnector.editor.action")}</FormLabel>
          <Select
            items={items}
            onValueChange={(action) => {
              if (action && action !== field.value) {
                field.onChange(action)
                onActionChange()
              }
            }}
            value={field.value}
          >
            <FormControl>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
            </FormControl>
            <SelectContent>
              {(["contacts", "opportunities"] as const).map((group) => (
                <SelectGroup key={group}>
                  <SelectLabel>{groupLabels[group]}</SelectLabel>
                  {items
                    .filter(
                      ({ value }) =>
                        LEAD_CONNECTOR_ACTION_SPECS[
                          value as LeadConnectorAction
                        ].group === group,
                    )
                    .map(({ value, label }) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </FormItem>
      )}
    />
  )
}

/** The action and exactly the fields it takes. */
export const ActionFields = ({ onActionChange }: ActionSelectProps) => {
  const t = useTranslations()
  const { control } = useFormContext<LeadConnectorFormValues>()
  const action = useWatch({ control, name: "request.action" })
  const {
    fields,
    required,
    requireOneOf = [],
    effect,
  } = LEAD_CONNECTOR_ACTION_SPECS[action]

  const descriptionOf = (key: LeadConnectorFieldKey) => {
    if (requireOneOf.includes(key)) {
      return t("leadConnector.editor.help.emailOrPhone")
    }
    if (key === "tags") {
      return t("leadConnector.editor.help.tags")
    }
    if (key === "customFields") {
      return t("leadConnector.editor.help.customFields", {
        example: CUSTOM_FIELDS_EXAMPLE,
      })
    }
  }

  return (
    <>
      <ActionSelect onActionChange={onActionChange} />
      {fields.map((key) => {
        const label = t(FIELD_LABEL_KEYS[key])
        const isRequired = required.includes(key)
        if (key === "status") {
          return (
            <StatusField
              action={action}
              key={key}
              label={label}
              required={isRequired}
            />
          )
        }
        if (key === "getCalendarEvents") {
          return <CalendarEventsField key={key} label={label} />
        }
        return (
          <VariableTextField
            deps={requireOneOf
              .filter((other) => requireOneOf.includes(key) && other !== key)
              .map((other): FieldName => `request.fields.${other}`)}
            description={descriptionOf(key)}
            key={key}
            label={label}
            multiline={key === "customFields"}
            name={`request.fields.${key}`}
            required={isRequired}
          />
        )
      })}
      {/* Key names, not values: the server does not fill variables in here. */}
      {effect === "read" ? (
        <InputField<LeadConnectorFormValues>
          description={t("leadConnector.editor.help.keysToRemove")}
          label={t("leadConnector.editor.fields.keysToRemove")}
          name="keysToRemove"
          required
        />
      ) : null}
    </>
  )
}
