import type { ToolBodyNode } from "@chatbotx.io/business"
import type {
  ToolMethod,
  ToolParameterSource,
  ToolRequest,
  ToolResource,
  ToolScalarParameter,
  ToolScalarType,
} from "./connection-types"

// The editable shape of an action. Names live in the rows, not in record keys,
// so a rename while typing cannot collide or reorder; `draftToRequest` builds
// the API shape and `validateToolDraft` mirrors the API's own checks.

export type ParamLocation = "path" | "query" | "header"

export type DraftScalar = {
  kind: "scalar"
  scalarType: ToolScalarType
  description: string
  source: ToolParameterSource
}
type DraftObject = {
  kind: "object"
  description: string
  fields: DraftField[]
}
type DraftArray = {
  kind: "array"
  description: string
  items: DraftNode
}
export type DraftNode = DraftScalar | DraftObject | DraftArray
export type DraftField = {
  id: number
  name: string
  required: boolean
  node: DraftNode
}
export type DraftParam = {
  id: number
  location: ParamLocation
  name: string
  required: boolean
  scalarType: ToolScalarType
  description: string
  source: ToolParameterSource
}
export type ToolDraft = {
  name: string
  description: string
  method: ToolMethod
  path: string
  params: DraftParam[]
  bodyFields: DraftField[]
  requiresUserAuth: boolean
}

export type ToolIssueCode =
  | "nameRequired"
  | "descriptionRequired"
  | "pathMustStartWithSlash"
  | "placeholderWithoutInput"
  | "inputWithoutPlaceholder"
  | "inputNameRequired"
  | "inputNameDuplicate"
  | "fixedValueInvalid"
export type ToolIssue = { code: ToolIssueCode; name: string }

export const METHODS_WITH_BODY: readonly ToolMethod[] = ["POST", "PUT", "PATCH"]
export const MAX_BODY_DEPTH = 4

let lastDraftId = 0
export const newDraftId = (): number => {
  lastDraftId += 1
  return lastDraftId
}

export const emptyScalarNode = (
  scalarType: ToolScalarType = "string",
  description = "",
): DraftScalar => ({
  kind: "scalar",
  scalarType,
  description,
  source: { source: "agent" },
})

export const emptyField = (): DraftField => ({
  id: newDraftId(),
  name: "",
  required: false,
  node: emptyScalarNode(),
})

export const emptyParam = (location: ParamLocation, name = ""): DraftParam => ({
  id: newDraftId(),
  location,
  name,
  required: location === "path",
  scalarType: "string",
  description: "",
  source: { source: "agent" },
})

const LEADING_SLASHES = /^\/+/

/** Exactly one leading slash: "get", "/get" and "//get" all become "/get"; an empty path stays empty. */
export const normalizeToolPath = (path: string): string => {
  const trimmed = path.trim()
  return trimmed === "" ? "" : `/${trimmed.replace(LEADING_SLASHES, "")}`
}

export const emptyToolDraft = (): ToolDraft => ({
  name: "",
  description: "",
  method: "GET",
  path: "",
  params: [],
  bodyFields: [],
  requiresUserAuth: false,
})

const blankToNull = (value: string): string | null => {
  const trimmed = value.trim()
  return trimmed === "" ? null : trimmed
}

// ------------------------------------------------------------------ API -> draft

const nodeFromApi = (node: ToolBodyNode): DraftNode => {
  switch (node.type) {
    case "object":
      return {
        kind: "object",
        description: node.description ?? "",
        fields: Object.entries(node.properties).map(([name, child]) => ({
          id: newDraftId(),
          name,
          required: node.required.includes(name),
          node: nodeFromApi(child),
        })),
      }
    case "array":
      return {
        kind: "array",
        description: node.description ?? "",
        items: nodeFromApi(node.items),
      }
    default:
      return {
        kind: "scalar",
        scalarType: node.type,
        description: node.description ?? "",
        source: node.source,
      }
  }
}

const paramsFromApi = (
  location: ParamLocation,
  record: Record<string, ToolScalarParameter>,
): DraftParam[] =>
  Object.entries(record).map(([name, parameter]) => ({
    id: newDraftId(),
    location,
    name,
    required: location === "path" || parameter.required,
    scalarType: parameter.type,
    description: parameter.description ?? "",
    source: parameter.source,
  }))

export const toolToDraft = (tool: ToolResource): ToolDraft => {
  const { request } = tool
  const body = request.body
  return {
    name: tool.name,
    description: tool.description,
    method: request.method,
    path: request.path,
    params: [
      ...paramsFromApi("path", request.pathParameters),
      ...paramsFromApi("query", request.queryParameters),
      ...paramsFromApi("header", request.headers),
    ],
    bodyFields: Object.entries(body?.params ?? {}).map(([name, node]) => ({
      id: newDraftId(),
      name,
      required: body?.required.includes(name) ?? false,
      node: nodeFromApi(node),
    })),
    requiresUserAuth: tool.requiresUserAuth,
  }
}

// ------------------------------------------------------------------ draft -> API

const nodeToApi = (node: DraftNode): ToolBodyNode => {
  switch (node.kind) {
    case "object":
      return {
        type: "object",
        description: blankToNull(node.description),
        properties: fieldsToRecord(node.fields),
        required: requiredNames(node.fields),
      }
    case "array":
      return {
        type: "array",
        description: blankToNull(node.description),
        items: nodeToApi(node.items),
      }
    default:
      return {
        type: node.scalarType,
        description: blankToNull(node.description),
        source: node.source,
      }
  }
}

const fieldsToRecord = (fields: DraftField[]): Record<string, ToolBodyNode> =>
  Object.fromEntries(
    fields.map((field) => [field.name.trim(), nodeToApi(field.node)]),
  )

const requiredNames = (fields: DraftField[]): string[] =>
  fields.filter((field) => field.required).map((field) => field.name.trim())

const paramsToRecord = (
  params: DraftParam[],
  location: ParamLocation,
): Record<string, ToolScalarParameter> =>
  Object.fromEntries(
    params
      .filter((param) => param.location === location)
      .map((param) => [
        param.name.trim(),
        {
          type: param.scalarType,
          description: blankToNull(param.description),
          required: location === "path" || param.required,
          source: param.source,
        },
      ]),
  )

export const draftToRequest = (draft: ToolDraft): ToolRequest => ({
  method: draft.method,
  path: normalizeToolPath(draft.path),
  pathParameters: paramsToRecord(draft.params, "path"),
  queryParameters: paramsToRecord(draft.params, "query"),
  headers: paramsToRecord(draft.params, "header"),
  body:
    METHODS_WITH_BODY.includes(draft.method) && draft.bodyFields.length > 0
      ? {
          params: fieldsToRecord(draft.bodyFields),
          required: requiredNames(draft.bodyFields),
        }
      : null,
})

/** What is sent on save; also what "unsaved changes" compares. */
export const draftSignature = (draft: ToolDraft): string =>
  JSON.stringify([
    draft.description.trim(),
    draft.requiresUserAuth,
    draftToRequest(draft),
  ])

// ------------------------------------------------------------------ validation

const PLACEHOLDER_PATTERN = /\{([^{}/]+)\}/g

export const pathPlaceholders = (path: string): string[] => [
  ...new Set(Array.from(path.matchAll(PLACEHOLDER_PATTERN), (m) => m[1])),
]

const INTEGER_PATTERN = /^-?\d+$/

const FIXED_VALUE_CHECKS = {
  string: () => true,
  integer: (value) => INTEGER_PATTERN.test(value.trim()),
  number: (value) => value.trim() !== "" && Number.isFinite(Number(value)),
  boolean: (value) => value === "true" || value === "false",
} as const satisfies Record<ToolScalarType, (value: string) => boolean>

const sourceIssue = (
  name: string,
  scalarType: ToolScalarType,
  source: ToolParameterSource,
): ToolIssue[] =>
  source.source === "fixed" && !FIXED_VALUE_CHECKS[scalarType](source.value)
    ? [{ code: "fixedValueInvalid", name }]
    : []

const duplicateNames = (names: string[]): string[] =>
  names.filter((name, index) => name !== "" && names.indexOf(name) !== index)

const fieldIssues = (fields: DraftField[]): ToolIssue[] => [
  ...fields
    .filter((field) => field.name.trim() === "")
    .map((): ToolIssue => ({ code: "inputNameRequired", name: "" })),
  ...duplicateNames(fields.map((field) => field.name.trim())).map(
    (name): ToolIssue => ({ code: "inputNameDuplicate", name }),
  ),
  ...fields.flatMap((field) => nodeIssues(field.name.trim(), field.node)),
]

const nodeIssues = (name: string, node: DraftNode): ToolIssue[] => {
  switch (node.kind) {
    case "object":
      return fieldIssues(node.fields)
    case "array":
      return nodeIssues(name, node.items)
    default:
      return sourceIssue(name, node.scalarType, node.source)
  }
}

/** The API's own rules, so a mistake shows next to the form instead of as a failed save. */
export const validateToolDraft = (
  draft: ToolDraft,
  { requireName }: { requireName: boolean },
): ToolIssue[] => {
  const issues: ToolIssue[] = []
  if (requireName && draft.name.trim() === "") {
    issues.push({ code: "nameRequired", name: "" })
  }
  if (draft.description.trim() === "") {
    issues.push({ code: "descriptionRequired", name: "" })
  }
  const path = normalizeToolPath(draft.path)
  if (path === "") {
    issues.push({ code: "pathMustStartWithSlash", name: "" })
  }
  const pathNames = draft.params
    .filter((param) => param.location === "path")
    .map((param) => param.name.trim())
  const placeholders = pathPlaceholders(path)
  for (const placeholder of placeholders) {
    if (!pathNames.includes(placeholder)) {
      issues.push({ code: "placeholderWithoutInput", name: placeholder })
    }
  }
  for (const name of pathNames) {
    if (name !== "" && !placeholders.includes(name)) {
      issues.push({ code: "inputWithoutPlaceholder", name })
    }
  }
  for (const location of ["path", "query", "header"] as const) {
    const names = draft.params
      .filter((param) => param.location === location)
      .map((param) => param.name.trim())
    if (names.includes("")) {
      issues.push({ code: "inputNameRequired", name: "" })
    }
    for (const name of duplicateNames(names)) {
      issues.push({ code: "inputNameDuplicate", name })
    }
  }
  for (const param of draft.params) {
    issues.push(
      ...sourceIssue(param.name.trim(), param.scalarType, param.source),
    )
  }
  if (METHODS_WITH_BODY.includes(draft.method)) {
    issues.push(...fieldIssues(draft.bodyFields))
  }
  return issues
}
