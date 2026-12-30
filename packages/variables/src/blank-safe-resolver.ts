import { contactVariableService } from "./contact-variable"
import type { ReplaceVariableProps } from "./schema"
import { extractVariables, interpolate } from "./utils"

/** Who the variables are resolved for. */
export type BlankSafeResolverSource = Parameters<
  typeof contactVariableService.getAll
>[0]

export type BlankSafeResolver = (
  text: string,
  /** `json` escapes each value for use inside a JSON string. */
  opts?: { json?: boolean },
) => Promise<string>

const escapeForJsonString = (value: string): string =>
  JSON.stringify(value).slice(1, -1)

/**
 * A resolver that never leaves a `{{placeholder}}` in its output: an unknown or
 * empty variable becomes "". Use it where the placeholder text must not reach
 * an external system. Contact data is loaded once, on the first text that has a
 * variable.
 */
export const createBlankSafeResolver = (
  source: BlankSafeResolverSource,
): BlankSafeResolver => {
  let loading: Promise<ReplaceVariableProps> | undefined

  return async (text, opts) => {
    const names = extractVariables(text)
    if (names.length === 0) {
      return text
    }

    loading ??= contactVariableService.getAll(source)
    const variables = await loading

    const entries: [string, string][] = []
    for (const name of names) {
      // One name at a time, so a placeholder left over can be told apart from
      // one that a value happens to contain.
      const token = `{{${name}}}`
      const resolved = await contactVariableService.replaceAll({
        variables,
        text: token,
      })
      const value = resolved === token ? "" : resolved
      entries.push([name, opts?.json ? escapeForJsonString(value) : value])
    }

    // A single pass: values are never resolved again.
    return interpolate(text, Object.fromEntries(entries))
  }
}
