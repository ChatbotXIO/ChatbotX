"use client"

import { TOOL_SCALAR_TYPES } from "@chatbotx.io/business/meta-business-agent/constants"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  type DraftParam,
  emptyParam,
  type ParamLocation,
} from "../lib/tool-draft"
import { SCALAR_TYPE_LABEL_KEYS } from "../lib/tool-labels"
import { OptionSelect, type SelectOption } from "./option-select"
import { ToolSourceSelect } from "./tool-source-select"

const LOCATION_LABEL_KEYS = {
  path: "metaBusinessAgent.toolEditor.where.path",
  query: "metaBusinessAgent.toolEditor.where.query",
  header: "metaBusinessAgent.toolEditor.where.header",
} as const satisfies Record<ParamLocation, string>

const LOCATIONS = Object.keys(LOCATION_LABEL_KEYS) as ParamLocation[]

type ToolInputsTableProps = {
  params: DraftParam[]
  onChange: (params: DraftParam[]) => void
  disabled: boolean
}

/** The path, query and header inputs of an action: name, where it goes, type and where its value comes from. */
export function ToolInputsTable({
  params,
  onChange,
  disabled,
}: ToolInputsTableProps) {
  const t = useTranslations()
  const locationOptions: SelectOption<ParamLocation>[] = LOCATIONS.map(
    (location) => ({
      value: location,
      label: t(LOCATION_LABEL_KEYS[location]),
    }),
  )
  const typeOptions = TOOL_SCALAR_TYPES.map((type) => ({
    value: type,
    label: t(SCALAR_TYPE_LABEL_KEYS[type]),
  }))
  const patch = (id: number, change: Partial<DraftParam>) =>
    onChange(
      params.map((param) =>
        param.id === id ? { ...param, ...change } : param,
      ),
    )

  return (
    <div className="flex flex-col gap-2">
      {params.map((param) => {
        const label =
          param.name.trim() || t("metaBusinessAgent.toolEditor.body.unnamed")
        return (
          <div
            className="flex flex-col gap-2 rounded-md border p-2"
            data-testid="tool-input"
            key={param.id}
          >
            <div className="grid grid-cols-[minmax(0,1fr)_6rem_7rem] gap-2">
              <Input
                aria-label={t("metaBusinessAgent.toolEditor.inputName")}
                className="font-mono"
                disabled={disabled}
                onChange={(event) =>
                  patch(param.id, { name: event.target.value })
                }
                value={param.name}
              />
              <OptionSelect
                ariaLabel={t("metaBusinessAgent.toolEditor.inputWhere", {
                  name: label,
                })}
                className="w-full"
                disabled={disabled}
                onChange={(location) =>
                  patch(param.id, {
                    location,
                    required: location === "path" || param.required,
                  })
                }
                options={locationOptions}
                value={param.location}
              />
              <OptionSelect
                ariaLabel={t("metaBusinessAgent.toolEditor.inputType", {
                  name: label,
                })}
                className="w-full"
                disabled={disabled}
                onChange={(scalarType) => patch(param.id, { scalarType })}
                options={typeOptions}
                value={param.scalarType}
              />
            </div>
            <ToolSourceSelect
              disabled={disabled}
              name={label}
              onChange={(source) => patch(param.id, { source })}
              value={param.source}
            />
            <div className="flex items-center justify-between">
              <Label className="gap-1.5 font-normal text-xs">
                <Checkbox
                  aria-label={t("metaBusinessAgent.toolEditor.requiredOf", {
                    name: label,
                  })}
                  checked={param.location === "path" || param.required}
                  disabled={disabled || param.location === "path"}
                  onCheckedChange={(checked) =>
                    patch(param.id, { required: checked === true })
                  }
                />
                {t("metaBusinessAgent.toolEditor.required")}
              </Label>
              <Button
                aria-label={t("metaBusinessAgent.toolEditor.removeInput", {
                  name: label,
                })}
                disabled={disabled}
                onClick={() =>
                  onChange(params.filter((p) => p.id !== param.id))
                }
                size="icon"
                type="button"
                variant="ghost"
              >
                <Trash2Icon />
              </Button>
            </div>
          </div>
        )
      })}
      <Button
        className="self-start"
        disabled={disabled}
        onClick={() => onChange([...params, emptyParam("query")])}
        size="sm"
        type="button"
        variant="outline"
      >
        <PlusIcon />
        {t("metaBusinessAgent.toolEditor.addInput")}
      </Button>
    </div>
  )
}
