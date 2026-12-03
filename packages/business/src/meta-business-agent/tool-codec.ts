import type {
  ConnectorTool as MetaConnectorTool,
  CreateConnectorToolInput as MetaCreateConnectorToolInput,
  MacroBinding as MetaMacroBinding,
  RequestDefinition as MetaRequestDefinition,
  ToolBinding as MetaToolBinding,
  TransformationSpec as MetaTransformationSpec,
  UserAuthActionConfig as MetaUserAuthActionConfig,
} from "@chatbotx.io/integration-meta-business-agent"
import { validationException } from "../errors"
import {
  CONVERSATION_FIELD_BY_MACRO,
  type TOOL_METHODS,
  TOOL_SCALAR_TYPES,
} from "./constants"
import { metaBusinessAgentUnexpectedResponseException } from "./errors"

// ------------------------------------------------------------ Connector tools

export type ToolMethod = (typeof TOOL_METHODS)[number]

export type ToolScalarType = (typeof TOOL_SCALAR_TYPES)[number]

export type ToolConversationField =
  (typeof CONVERSATION_FIELD_BY_MACRO)[MetaMacroBinding["macro"]]

type MacroByField = {
  [TMacro in keyof typeof CONVERSATION_FIELD_BY_MACRO as (typeof CONVERSATION_FIELD_BY_MACRO)[TMacro]]: TMacro
}
const MACRO_BY_CONVERSATION_FIELD = Object.fromEntries(
  Object.entries(CONVERSATION_FIELD_BY_MACRO).map(([macro, field]) => [
    field,
    macro,
  ]),
) as MacroByField

const isMacro = (value: string): value is MetaMacroBinding["macro"] =>
  value in CONVERSATION_FIELD_BY_MACRO

/** Where a value comes from: the agent decides it, the tool fixes it, or the conversation supplies it. */
export type AgentSource = { source: "agent" }
export type FixedSource = { source: "fixed"; value: string }
export type ConversationSource = {
  source: "conversation"
  field: ToolConversationField
}
export type ToolParameterSource = AgentSource | FixedSource | ConversationSource

export type ToolScalarParameter = {
  type: ToolScalarType
  description: string | null
  required: boolean
  source: ToolParameterSource
}

/** A body field: scalars carry a source, containers never do (Meta rejects a binding on them). */
export type ToolScalarNode = {
  type: ToolScalarType
  description: string | null
  source: ToolParameterSource
}
export type ToolObjectNode = {
  type: "object"
  description: string | null
  properties: Record<string, ToolBodyNode>
  required: string[]
}
export type ToolArrayNode = {
  type: "array"
  description: string | null
  items: ToolBodyNode
}
export type ToolBodyNode = ToolScalarNode | ToolObjectNode | ToolArrayNode

export type ToolBody = {
  params: Record<string, ToolBodyNode>
  required: string[]
}

export type ToolRequest = {
  method: ToolMethod
  path: string
  pathParameters: Record<string, ToolScalarParameter>
  queryParameters: Record<string, ToolScalarParameter>
  headers: Record<string, ToolScalarParameter>
  body: ToolBody | null
}

/** Advanced fields: read, kept on edit and replaced only when sent (clearing a populated one is unverified). */
export type ToolTransformationSpec = MetaTransformationSpec
export type ToolUserAuthAction = MetaUserAuthActionConfig

export type Tool = {
  id: string
  name: string
  description: string
  request: ToolRequest
  requiresUserAuth: boolean
  transformationSpec: ToolTransformationSpec | null
  userAuthAction: ToolUserAuthAction | null
}

export type ToolInput = {
  name: string
  description: string
  request: ToolRequest
  requiresUserAuth: boolean
  transformationSpec?: ToolTransformationSpec
  userAuthAction?: ToolUserAuthAction
}
export type ToolPatch = Partial<ToolInput>

type MetaBodyNode = NonNullable<
  NonNullable<MetaRequestDefinition["body"]>["params"][string]
>
type MetaParameterNode = NonNullable<
  MetaRequestDefinition["path_parameters"]
>[string]

const PLACEHOLDER_PATTERN = /\{([^{}]+)\}/g

const toBinding = (
  source: ToolParameterSource,
): MetaToolBinding | undefined => {
  switch (source.source) {
    case "agent":
      return
    case "fixed":
      return { kind: "default", value: source.value }
    case "conversation":
      return { kind: "macro", macro: MACRO_BY_CONVERSATION_FIELD[source.field] }
    default:
      return source satisfies never
  }
}

const fromBinding = (
  binding: MetaToolBinding | null | undefined,
): ToolParameterSource => {
  if (!binding) {
    return { source: "agent" }
  }
  if (binding.kind === "default") {
    return { source: "fixed", value: binding.value }
  }
  return {
    source: "conversation",
    field: CONVERSATION_FIELD_BY_MACRO[binding.macro],
  }
}

const withOptional = <TKey extends string, TValue>(
  key: TKey,
  value: TValue | undefined,
): { [K in TKey]?: TValue } =>
  (value === undefined ? {} : { [key]: value }) as { [K in TKey]?: TValue }

const toMetaParameter = (
  parameter: ToolScalarParameter,
  isPath: boolean,
): MetaParameterNode => ({
  type: parameter.type,
  ...(parameter.description === null
    ? {}
    : { description: parameter.description }),
  // A path parameter is always required, and Meta ignores the flag there.
  ...(isPath ? {} : { required: parameter.required }),
  ...withOptional("binding", toBinding(parameter.source)),
})

const toMetaParameters = (
  parameters: Record<string, ToolScalarParameter>,
  isPath: boolean,
): Record<string, MetaParameterNode> | undefined =>
  Object.keys(parameters).length === 0
    ? undefined
    : Object.fromEntries(
        Object.entries(parameters).map(([name, parameter]) => [
          name,
          toMetaParameter(parameter, isPath),
        ]),
      )

/** Nested nodes travel as JSON strings, so one level encodes its children first. */
const toMetaBodyNode = (node: ToolBodyNode): MetaBodyNode => {
  const description =
    node.description === null ? {} : { description: node.description }
  switch (node.type) {
    case "object":
      return {
        type: "object",
        ...description,
        properties: Object.fromEntries(
          Object.entries(node.properties).map(([name, child]) => [
            name,
            JSON.stringify(toMetaBodyNode(child)),
          ]),
        ),
        ...(node.required.length > 0 ? { required: node.required } : {}),
      }
    case "array":
      return {
        type: "array",
        ...description,
        items: JSON.stringify(toMetaBodyNode(node.items)),
      }
    default:
      return {
        type: node.type,
        ...description,
        ...withOptional("binding", toBinding(node.source)),
      }
  }
}

/** The vendor request definition for a friendly one; the inverse of `fromMetaRequest`. */
export const encodeToolRequest = (
  request: ToolRequest,
): MetaRequestDefinition => ({
  method: request.method,
  path: request.path,
  ...withOptional(
    "path_parameters",
    toMetaParameters(request.pathParameters, true),
  ),
  ...withOptional(
    "query_parameters",
    toMetaParameters(request.queryParameters, false),
  ),
  ...withOptional("headers", toMetaParameters(request.headers, false)),
  ...(request.body
    ? {
        body: {
          content_type: "application/json" as const,
          params: Object.fromEntries(
            Object.entries(request.body.params).map(([name, node]) => [
              name,
              toMetaBodyNode(node),
            ]),
          ),
          ...(request.body.required.length > 0
            ? { required: request.body.required }
            : {}),
        },
      }
    : {}),
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isScalarType = (value: unknown): value is ToolScalarType =>
  (TOOL_SCALAR_TYPES as readonly unknown[]).includes(value)

const isBodyNodeType = (value: unknown): value is ToolBodyNode["type"] =>
  value === "object" || value === "array" || isScalarType(value)

/** A body node arrives as a JSON string; anything unreadable is an unexpected answer, never a guess. */
const parseNestedNode = (raw: string): MetaBodyNode => {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw metaBusinessAgentUnexpectedResponseException()
  }
  if (!(isRecord(parsed) && isBodyNodeType(parsed.type))) {
    throw metaBusinessAgentUnexpectedResponseException()
  }
  const { binding } = parsed
  return {
    type: parsed.type,
    description:
      typeof parsed.description === "string" ? parsed.description : null,
    required: Array.isArray(parsed.required)
      ? parsed.required.filter(
          (item): item is string => typeof item === "string",
        )
      : null,
    properties: isRecord(parsed.properties)
      ? Object.fromEntries(
          Object.entries(parsed.properties).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string",
          ),
        )
      : null,
    items: typeof parsed.items === "string" ? parsed.items : null,
    binding: parseNestedBinding(binding),
  }
}

const parseNestedBinding = (binding: unknown): MetaToolBinding | null => {
  if (binding === undefined || binding === null) {
    return null
  }
  if (!isRecord(binding)) {
    throw metaBusinessAgentUnexpectedResponseException()
  }
  if (binding.kind === "default" && typeof binding.value === "string") {
    return { kind: "default", value: binding.value }
  }
  if (
    binding.kind === "macro" &&
    typeof binding.macro === "string" &&
    isMacro(binding.macro)
  ) {
    return { kind: "macro", macro: binding.macro }
  }
  throw metaBusinessAgentUnexpectedResponseException()
}

const fromMetaBodyNode = (node: MetaBodyNode): ToolBodyNode => {
  const description = node.description ?? null
  switch (node.type) {
    case "object":
      return {
        type: "object",
        description,
        properties: Object.fromEntries(
          Object.entries(node.properties ?? {}).map(([name, raw]) => [
            name,
            fromMetaBodyNode(parseNestedNode(raw)),
          ]),
        ),
        required: node.required ?? [],
      }
    case "array":
      if (!node.items) {
        throw metaBusinessAgentUnexpectedResponseException()
      }
      return {
        type: "array",
        description,
        items: fromMetaBodyNode(parseNestedNode(node.items)),
      }
    default:
      return {
        type: node.type,
        description,
        source: fromBinding(node.binding),
      }
  }
}

const fromMetaParameters = (
  parameters: Record<string, MetaParameterNode> | null | undefined,
  isPath: boolean,
): Record<string, ToolScalarParameter> =>
  Object.fromEntries(
    Object.entries(parameters ?? {}).map(([name, node]) => [
      name,
      {
        type: node.type,
        description: node.description ?? null,
        required: isPath || (node.required ?? false),
        source: fromBinding(node.binding),
      },
    ]),
  )

/** The friendly request for what Meta stores; the inverse of `encodeToolRequest`. */
export const fromMetaRequest = (
  definition: MetaConnectorTool["request_definition"],
): ToolRequest => ({
  method: definition.method,
  path: definition.path,
  pathParameters: fromMetaParameters(definition.path_parameters, true),
  queryParameters: fromMetaParameters(definition.query_parameters, false),
  headers: fromMetaParameters(definition.headers, false),
  body: definition.body
    ? {
        params: Object.fromEntries(
          Object.entries(definition.body.params).map(([name, node]) => [
            name,
            fromMetaBodyNode(node),
          ]),
        ),
        required: definition.body.required ?? [],
      }
    : null,
})

export const decodeTool = (meta: MetaConnectorTool): Tool => ({
  id: meta.id,
  name: meta.name,
  description: meta.description,
  request: fromMetaRequest(meta.request_definition),
  requiresUserAuth: meta.user_auth_required,
  transformationSpec: meta.transformation_spec ?? null,
  userAuthAction: meta.user_auth_action_config ?? null,
})

/** The vendor body for a tool; the advanced fields are left out unless given. */
export const encodeToolInput = (
  input: ToolInput,
): MetaCreateConnectorToolInput => ({
  name: input.name,
  description: input.description,
  request_definition: encodeToolRequest(input.request),
  user_auth_required: input.requiresUserAuth,
  ...withOptional("user_auth_action_config", input.userAuthAction),
  ...withOptional("transformation_spec", input.transformationSpec),
})

/** Key order never matters to Meta, so equality is compared on a canonical form. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`
  }
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

/** Whether a stored tool already has this name and definition (a retried create). */
export const isSameToolDefinition = (tool: Tool, input: ToolInput): boolean =>
  tool.name === input.name &&
  tool.description === input.description &&
  tool.requiresUserAuth === input.requiresUserAuth &&
  canonical(tool.request) === canonical(input.request) &&
  canonical(tool.transformationSpec) ===
    canonical(input.transformationSpec ?? null) &&
  canonical(tool.userAuthAction) === canonical(input.userAuthAction ?? null)

const INTEGER_TEXT = /^-?\d+$/

const SCALAR_VALUE_CHECKS: Record<ToolScalarType, (value: string) => boolean> =
  {
    string: () => true,
    integer: (value) => INTEGER_TEXT.test(value),
    number: (value) => value.trim() !== "" && Number.isFinite(Number(value)),
    boolean: (value) => value === "true" || value === "false",
  }

const nodeLabel = (path: string): string => path || "body"

const validateNode = (
  node: ToolBodyNode,
  path: string,
  problems: string[],
): void => {
  switch (node.type) {
    case "object": {
      const keys = new Set(Object.keys(node.properties))
      for (const name of node.required) {
        if (!keys.has(name)) {
          problems.push(
            `${nodeLabel(path)}: "${name}" is required but not defined`,
          )
        }
      }
      for (const [name, child] of Object.entries(node.properties)) {
        validateNode(child, `${path}.${name}`, problems)
      }
      return
    }
    case "array":
      validateNode(node.items, `${path}[]`, problems)
      return
    default:
      validateSource(node, path, problems)
  }
}

const validateSource = (
  node: Pick<ToolScalarNode, "type" | "source">,
  path: string,
  problems: string[],
): void => {
  if (
    node.source.source === "fixed" &&
    !SCALAR_VALUE_CHECKS[node.type](node.source.value)
  ) {
    problems.push(`${path}: the fixed value is not a valid ${node.type}`)
  }
}

/**
 * Meta's own checks are only partly reported back (a binding on an object, a
 * path placeholder with no parameter), so the rules that matter are repeated
 * here and every problem is listed at once.
 */
export const validateToolInput = (input: ToolInput): void => {
  const problems: string[] = []
  if (!input.name.trim()) {
    problems.push("name: enter a name")
  }
  if (!input.request.path.startsWith("/")) {
    problems.push("path: must start with /")
  }
  const placeholders = new Set(
    [...input.request.path.matchAll(PLACEHOLDER_PATTERN)].map(
      (match) => match[1] ?? "",
    ),
  )
  const pathNames = new Set(Object.keys(input.request.pathParameters))
  for (const name of placeholders) {
    if (!pathNames.has(name)) {
      problems.push(`path: {${name}} has no path parameter`)
    }
  }
  for (const name of pathNames) {
    if (!placeholders.has(name)) {
      problems.push(`pathParameters: "${name}" is not in the path`)
    }
  }
  for (const [group, parameters] of [
    ["pathParameters", input.request.pathParameters],
    ["queryParameters", input.request.queryParameters],
    ["headers", input.request.headers],
  ] as const) {
    for (const [name, parameter] of Object.entries(parameters)) {
      validateSource(parameter, `${group}.${name}`, problems)
    }
  }
  const { body } = input.request
  if (body) {
    for (const name of body.required) {
      if (!(name in body.params)) {
        problems.push(`body: "${name}" is required but not defined`)
      }
    }
    for (const [name, node] of Object.entries(body.params)) {
      validateNode(node, name, problems)
    }
  }
  if (problems.length > 0) {
    throw validationException("tool", problems.join("; "), {
      problems: problems.length,
    })
  }
}

/** What a test supplies: a value per field name (path, query, header and top-level body fields share one list). */
export type ToolTestInput = Record<string, unknown>

type ValueCheck = (value: unknown) => boolean

const VALUE_CHECKS: Record<ToolScalarType, ValueCheck> = {
  string: (value) => typeof value === "string",
  integer: (value) => Number.isInteger(value),
  number: (value) => typeof value === "number" && Number.isFinite(value),
  boolean: (value) => typeof value === "boolean",
}

/** A fixed value is stored as text; a test sends it as its real type. */
const FIXED_VALUE_PARSERS: Record<ToolScalarType, (value: string) => unknown> =
  {
    string: (value) => value,
    integer: (value) => Number(value),
    number: (value) => Number(value),
    boolean: (value) => value === "true",
  }

const fillScalar = (
  node: Pick<ToolScalarNode, "type" | "source">,
  supplied: unknown,
  path: string,
  isRequired: boolean,
  problems: string[],
): unknown => {
  if (node.source.source === "fixed") {
    return FIXED_VALUE_PARSERS[node.type](node.source.value)
  }
  if (supplied === undefined || supplied === null) {
    if (isRequired) {
      problems.push(`${path}: a value is required`)
    }
    return
  }
  if (!VALUE_CHECKS[node.type](supplied)) {
    problems.push(
      `${path}: must be ${node.type === "integer" ? "an integer" : `a ${node.type}`}`,
    )
    return
  }
  return supplied
}

const fillNode = (
  node: ToolBodyNode,
  supplied: unknown,
  path: string,
  isRequired: boolean,
  problems: string[],
): unknown => {
  switch (node.type) {
    case "object": {
      if (supplied === undefined || supplied === null) {
        // Fixed children are filled even when the caller sent nothing for the object.
        if (isRequired || hasFixedDescendant(node)) {
          return fillObject(node, {}, path, problems)
        }
        return
      }
      if (!isRecord(supplied)) {
        problems.push(`${path}: must be an object`)
        return
      }
      return fillObject(node, supplied, path, problems)
    }
    case "array": {
      if (supplied === undefined || supplied === null) {
        if (isRequired) {
          problems.push(`${path}: a value is required`)
        }
        return
      }
      if (!Array.isArray(supplied)) {
        problems.push(`${path}: must be a list`)
        return
      }
      return supplied.map((item, index) =>
        fillNode(node.items, item, `${path}[${index}]`, true, problems),
      )
    }
    default:
      return fillScalar(node, supplied, path, isRequired, problems)
  }
}

const hasFixedDescendant = (node: ToolObjectNode): boolean =>
  Object.values(node.properties).some((child) =>
    child.type === "object"
      ? hasFixedDescendant(child)
      : child.type !== "array" && child.source.source === "fixed",
  )

const fillObject = (
  node: ToolObjectNode,
  supplied: Record<string, unknown>,
  path: string,
  problems: string[],
): Record<string, unknown> => {
  const filled: Record<string, unknown> = {}
  for (const [name, child] of Object.entries(node.properties)) {
    const value = fillNode(
      child,
      supplied[name],
      `${path}.${name}`,
      node.required.includes(name),
      problems,
    )
    if (value !== undefined) {
      filled[name] = value
    }
  }
  return filled
}

/**
 * The run input for a test, checked before it is sent because Meta does not
 * check it (a missing required field is sent as an empty body). Fixed values are
 * filled in; "from the conversation" fields have no conversation here, so they
 * need a sample like any other field.
 */
export const fillToolTestInput = (
  request: ToolRequest,
  supplied: ToolTestInput,
): ToolTestInput => {
  const problems: string[] = []
  const filled: ToolTestInput = {}
  const scalars: [string, Record<string, ToolScalarParameter>, boolean][] = [
    ["pathParameters", request.pathParameters, true],
    ["queryParameters", request.queryParameters, false],
    ["headers", request.headers, false],
  ]
  for (const [, parameters, isPath] of scalars) {
    for (const [name, parameter] of Object.entries(parameters)) {
      const value = fillScalar(
        parameter,
        supplied[name],
        name,
        isPath || parameter.required,
        problems,
      )
      if (value !== undefined) {
        filled[name] = value
      }
    }
  }
  for (const [name, node] of Object.entries(request.body?.params ?? {})) {
    const value = fillNode(
      node,
      supplied[name],
      name,
      request.body?.required.includes(name) ?? false,
      problems,
    )
    if (value !== undefined) {
      filled[name] = value
    }
  }
  if (problems.length > 0) {
    throw validationException("input", problems.join("; "), {
      problems: problems.length,
    })
  }
  return filled
}
