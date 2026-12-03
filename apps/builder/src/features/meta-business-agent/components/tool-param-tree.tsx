"use client"

import { TOOL_SCALAR_TYPES } from "@chatbotx.io/business/meta-business-agent/constants"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Checkbox } from "@chatbotx.io/ui/components/ui/checkbox"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  type DraftField,
  type DraftNode,
  emptyField,
  emptyScalarNode,
  MAX_BODY_DEPTH,
} from "../lib/tool-draft"
import { SCALAR_TYPE_LABEL_KEYS } from "../lib/tool-labels"
import { OptionSelect, type SelectOption } from "./option-select"
import { ToolSourceSelect } from "./tool-source-select"

type NodeType = "object" | "array" | (typeof TOOL_SCALAR_TYPES)[number]

const nodeTypeOf = (node: DraftNode): NodeType =>
  node.kind === "scalar" ? node.scalarType : node.kind

/** Switching type keeps the description and drops what no longer applies. */
const retype = (node: DraftNode, type: NodeType): DraftNode => {
  switch (type) {
    case "object":
      return { kind: "object", description: node.description, fields: [] }
    case "array":
      return {
        kind: "array",
        description: node.description,
        items: emptyScalarNode(),
      }
    default:
      return emptyScalarNode(type, node.description)
  }
}

type NodeEditorProps = {
  node: DraftNode
  label: string
  onChange: (node: DraftNode) => void
  disabled: boolean
  depth: number
}

function NodeEditor({
  node,
  label,
  onChange,
  disabled,
  depth,
}: NodeEditorProps) {
  const t = useTranslations()
  const typeOptions: SelectOption<NodeType>[] = [
    ...TOOL_SCALAR_TYPES.map((type) => ({
      value: type,
      label: t(SCALAR_TYPE_LABEL_KEYS[type]),
    })),
    ...(depth < MAX_BODY_DEPTH
      ? [
          {
            value: "object" as const,
            label: t("metaBusinessAgent.toolEditor.body.object"),
          },
          {
            value: "array" as const,
            label: t("metaBusinessAgent.toolEditor.body.array"),
          },
        ]
      : []),
  ]
  return (
    <div className="flex flex-col gap-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <OptionSelect
          ariaLabel={t("metaBusinessAgent.toolEditor.body.typeOf", {
            name: label,
          })}
          className="w-full"
          disabled={disabled}
          onChange={(type) => onChange(retype(node, type))}
          options={typeOptions}
          value={nodeTypeOf(node)}
        />
        <Input
          aria-label={t("metaBusinessAgent.toolEditor.body.descriptionOf", {
            name: label,
          })}
          disabled={disabled}
          onChange={(event) =>
            onChange({ ...node, description: event.target.value })
          }
          placeholder={t(
            "metaBusinessAgent.toolEditor.body.descriptionPlaceholder",
          )}
          value={node.description}
        />
      </div>
      {node.kind === "scalar" ? (
        <ToolSourceSelect
          disabled={disabled}
          name={label}
          onChange={(source) => onChange({ ...node, source })}
          value={node.source}
        />
      ) : null}
      {node.kind === "object" ? (
        <ToolParamTree
          depth={depth + 1}
          disabled={disabled}
          fields={node.fields}
          onChange={(fields) => onChange({ ...node, fields })}
        />
      ) : null}
      {node.kind === "array" ? (
        <div className="flex flex-col gap-2 border-s ps-3">
          <p className="text-muted-foreground text-xs">
            {t("metaBusinessAgent.toolEditor.body.listItems")}
          </p>
          <NodeEditor
            depth={depth + 1}
            disabled={disabled}
            label={`${label}[]`}
            node={node.items}
            onChange={(items) => onChange({ ...node, items })}
          />
        </div>
      ) : null}
    </div>
  )
}

type ToolParamTreeProps = {
  fields: DraftField[]
  onChange: (fields: DraftField[]) => void
  disabled: boolean
  depth?: number
}

/**
 * The fields of a JSON body (or of an object inside it), recursively. A field
 * is a scalar (with a source), a group of fields or a list; only a scalar can
 * take a source or fixed value (Meta rejects a binding on a group or list).
 */
export function ToolParamTree({
  fields,
  onChange,
  disabled,
  depth = 0,
}: ToolParamTreeProps) {
  const t = useTranslations()
  const patch = (id: number, change: Partial<DraftField>) =>
    onChange(
      fields.map((field) =>
        field.id === id ? { ...field, ...change } : field,
      ),
    )

  return (
    <div className="flex flex-col gap-2">
      {fields.map((field) => {
        const label =
          field.name.trim() || t("metaBusinessAgent.toolEditor.body.unnamed")
        return (
          <div
            className="flex flex-col gap-2 rounded-md border p-2"
            data-testid="body-field"
            key={field.id}
          >
            <div className="flex items-center gap-2">
              <Input
                aria-label={t("metaBusinessAgent.toolEditor.body.fieldName")}
                disabled={disabled}
                onChange={(event) =>
                  patch(field.id, { name: event.target.value })
                }
                value={field.name}
              />
              <Label className="shrink-0 gap-1.5 font-normal text-xs">
                <Checkbox
                  aria-label={t(
                    "metaBusinessAgent.toolEditor.body.requiredOf",
                    {
                      name: label,
                    },
                  )}
                  checked={field.required}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    patch(field.id, { required: checked === true })
                  }
                />
                {t("metaBusinessAgent.toolEditor.required")}
              </Label>
              <Button
                aria-label={t("metaBusinessAgent.toolEditor.body.removeField", {
                  name: label,
                })}
                disabled={disabled}
                onClick={() =>
                  onChange(fields.filter((f) => f.id !== field.id))
                }
                size="icon"
                type="button"
                variant="ghost"
              >
                <Trash2Icon />
              </Button>
            </div>
            <NodeEditor
              depth={depth}
              disabled={disabled}
              label={label}
              node={field.node}
              onChange={(node) => patch(field.id, { node })}
            />
          </div>
        )
      })}
      <Button
        className="self-start"
        disabled={disabled}
        onClick={() => onChange([...fields, emptyField()])}
        size="sm"
        type="button"
        variant="outline"
      >
        <PlusIcon />
        {t("metaBusinessAgent.toolEditor.body.addField")}
      </Button>
    </div>
  )
}
