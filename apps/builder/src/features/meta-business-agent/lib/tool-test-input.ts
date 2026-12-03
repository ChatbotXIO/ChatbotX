import type {
  ConversationField,
  ToolRequest,
  ToolScalarType,
} from "./connection-types"

// What the "Test this action" form asks for, and how its text turns into the
// typed input `runToolTest` expects (one value per parameter name; the API
// checks it again and fills the fixed ones).

type TestFieldKind = ToolScalarType | "json"

export type TestField = {
  name: string
  kind: TestFieldKind
  required: boolean
  /** Set by the definition: shown filled in, never asked for. */
  fixedValue: string | null
  /** Bound to the conversation: a test has none, so it asks for a sample. */
  conversationField: ConversationField | null
}

type ScalarSource = ToolRequest["pathParameters"][string]["source"]

const fixedValueOf = (source: ScalarSource): string | null =>
  source.source === "fixed" ? source.value : null

const conversationOf = (source: ScalarSource): ConversationField | null =>
  source.source === "conversation" ? source.field : null

export const testFieldsOf = (request: ToolRequest): TestField[] => {
  const scalars = [
    ...Object.entries(request.pathParameters).map(
      ([name, parameter]) => [name, parameter, true] as const,
    ),
    ...Object.entries(request.queryParameters).map(
      ([name, parameter]) => [name, parameter, false] as const,
    ),
    ...Object.entries(request.headers).map(
      ([name, parameter]) => [name, parameter, false] as const,
    ),
  ].map(
    ([name, parameter, isPath]): TestField => ({
      name,
      kind: parameter.type,
      required: isPath || parameter.required,
      fixedValue: fixedValueOf(parameter.source),
      conversationField: conversationOf(parameter.source),
    }),
  )
  const body = Object.entries(request.body?.params ?? {}).map(
    ([name, node]): TestField =>
      node.type === "object" || node.type === "array"
        ? {
            name,
            kind: "json",
            required: request.body?.required.includes(name) ?? false,
            fixedValue: null,
            conversationField: null,
          }
        : {
            name,
            kind: node.type,
            required: request.body?.required.includes(name) ?? false,
            fixedValue: fixedValueOf(node.source),
            conversationField: conversationOf(node.source),
          },
  )
  return [...scalars, ...body]
}

export type TestInputProblemCode =
  | "missing"
  | "notInteger"
  | "notNumber"
  | "notBoolean"
  | "notJson"

export type TestInputResult =
  | { ok: true; input: Record<string, unknown> }
  | { ok: false; code: TestInputProblemCode; name: string }

type Parsed =
  | { ok: true; value: unknown }
  | { ok: false; code: TestInputProblemCode }

const parseJson = (text: string): Parsed => {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false, code: "notJson" }
  }
}

const INTEGER_PATTERN = /^-?\d+$/

const PARSERS = {
  string: (text) => ({ ok: true, value: text }),
  integer: (text) =>
    INTEGER_PATTERN.test(text.trim())
      ? { ok: true, value: Number(text) }
      : { ok: false, code: "notInteger" },
  number: (text) =>
    Number.isFinite(Number(text))
      ? { ok: true, value: Number(text) }
      : { ok: false, code: "notNumber" },
  boolean: (text) =>
    text === "true" || text === "false"
      ? { ok: true, value: text === "true" }
      : { ok: false, code: "notBoolean" },
  json: parseJson,
} as const satisfies Record<TestFieldKind, (text: string) => Parsed>

/** Checks the form before the run: a required input must be filled and every value must read as its type. */
export const buildTestInput = (
  fields: TestField[],
  values: Record<string, string>,
): TestInputResult => {
  const input: Record<string, unknown> = {}
  for (const field of fields) {
    if (field.fixedValue !== null) {
      continue
    }
    const text = (values[field.name] ?? "").trim()
    if (text === "") {
      if (field.required) {
        return { ok: false, code: "missing", name: field.name }
      }
      continue
    }
    const parsed = PARSERS[field.kind](text)
    if (!parsed.ok) {
      return { ok: false, code: parsed.code, name: field.name }
    }
    input[field.name] = parsed.value
  }
  return { ok: true, input }
}

/** A readable body: JSON is re-indented, anything else is shown as it came. */
export const prettyBody = (body: string): string => {
  try {
    return JSON.stringify(JSON.parse(body), null, 2)
  } catch {
    return body
  }
}
